import { describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { validatePennylaneConfig } from "@/lib/integrations/pennylane/client";
import {
  dbPublicationRegistry,
  publicationScope,
} from "@/lib/integrations/pennylane/cutoff-publication-registry";
import { publishStep } from "@/lib/integrations/pennylane/cutoff-publishing";
import { fakeClient, MOCK_BASE_URL } from "@/lib/integrations/pennylane/test-support";
import { FakePennylane } from "../../../scripts/dev-pennylane/api";
import type { Row } from "./core/types";
import { checkEntry, type EntryType, entryBlockers, prepareEntry, runDraft, writeGuard } from "./entry";

const existing = [
  {
    id: "9002",
    date: "2026-08-31",
    label: "Opencell PCA 2026-08",
    pieceNumber: "OPENCELL-PCA-2026-08",
    journalCode: "SIT",
    amount: "4200.00",
    matchedBy: ["opencell" as const],
    url: null,
  },
];

describe("règle de blocage de l'écriture", () => {
  const base = { type: "PCA" as EntryType, existing: [], registry: null, verified: true };

  it("laisse passer quand rien n'existe", () => {
    expect(entryBlockers(base)).toEqual({ blocked: false, resumable: false, messages: [], blockers: [] });
  });

  it("bloque dès qu'une écriture existe dans Pennylane", () => {
    const verdict = entryBlockers({ ...base, existing });
    expect(verdict.blocked).toBe(true);
    expect(verdict.messages.join(" ")).toContain("Une écriture PCA existe déjà");
  });

  it("bloque une republication enregistrée dans le registre d'idempotence", () => {
    const verdict = entryBlockers({
      ...base,
      registry: { scope: "s", status: "complete", remoteId: "9100", actor: "a@b.fr" },
    });
    expect(verdict.blocked).toBe(true);
    expect(verdict.messages[0]).toContain("Republication interdite");
  });

  it("bloque un envoi dont le résultat est incertain (pending)", () => {
    const verdict = entryBlockers({
      ...base,
      registry: { scope: "s", status: "pending", remoteId: null, actor: "a@b.fr" },
    });
    expect(verdict.blocked).toBe(true);
    expect(verdict.messages[0]).toContain("incertain");
  });

  it("permet de reprendre une publication créée mais incomplète, malgré l'écriture déjà distante", () => {
    const verdict = entryBlockers({
      ...base,
      existing,
      registry: { scope: "s", status: "created", remoteId: "9100", actor: "a@b.fr" },
    });
    expect(verdict).toMatchObject({ blocked: false, resumable: true });
  });

  it("échoue fermé si le contrôle Pennylane est impossible", () => {
    const verdict = entryBlockers({ ...base, verified: false });
    expect(verdict.blocked).toBe(true);
  });
});

describe("contrôle avant génération (Pennylane + registre)", () => {
  it("bloque la PCA d'une clôture déjà écrite et laisse passer un mois libre", async () => {
    const db = await createTestDb();
    const client = fakeClient(new FakePennylane());
    const blocked = await checkEntry(db, client, null, { type: "PCA", month: "2026-08" });
    expect(blocked).toMatchObject({ blocked: true, verified: true });
    expect(blocked.existing.map((e) => e.id)).toEqual(["9002"]);
    const free = await checkEntry(db, client, null, { type: "PCA", month: "2026-09" });
    expect(free).toMatchObject({ blocked: false, verified: true, existing: [] });
  });

  it("bloque la FAE d'une clôture déjà écrite", async () => {
    const check = await checkEntry(await createTestDb(), fakeClient(new FakePennylane()), null, {
      type: "FAE",
      month: "2026-08",
    });
    expect(check.blocked).toBe(true);
    expect(check.existing.map((e) => e.id)).toEqual(["9001"]);
  });

  it("le registre d'idempotence bloque même si Pennylane ne montre plus l'écriture", async () => {
    const db = await createTestDb();
    const client = fakeClient(new FakePennylane());
    const registry = dbPublicationRegistry(db);
    const scope = publicationScope(MOCK_BASE_URL, "mock-company", "PCA", "2026-09-30");
    await registry.insertPending({
      scope,
      module: "PCA",
      fingerprint: "f",
      actor: "marcel@bios.fr",
      prepared: {},
    });
    await registry.markCreated(scope, "9100");
    await registry.markComplete(scope);
    const check = await checkEntry(db, client, null, { type: "PCA", month: "2026-09" });
    expect(check.existing).toEqual([]);
    expect(check.blocked).toBe(true);
    expect(check.registry).toMatchObject({ status: "complete", remoteId: "9100" });
  });

  it("bloque quand Pennylane n'est pas configuré (échec fermé)", async () => {
    const check = await checkEntry(await createTestDb(), null, "PENNYLANE_API_TOKEN est absent.", {
      type: "PCA",
      month: "2026-09",
    });
    expect(check).toMatchObject({ blocked: true, verified: false });
    expect(check.messages.join(" ")).toContain("PENNYLANE_API_TOKEN");
  });
});

const PCA_ROWS: Row[] = [
  {
    Client: "ACME SAS",
    "N° facture": "F-202509-0001",
    "Montant HT": "1200.00",
    "Code analytique": "SUTST-FR-T20",
    "Date début": "2026-07-01",
    "Date fin": "2027-06-30",
    Compte: "706",
  },
];

describe("génération et publication de l'écriture PCA", () => {
  it("prépare la charge utile exacte (identifiants Pennylane) et équilibrée", async () => {
    const api = new FakePennylane();
    const run = runDraft("PCA", "2026-09", { rows: PCA_ROWS, revision: 3 });
    const { preview, prepared } = await prepareEntry(fakeClient(api), run, { type: "PCA", month: "2026-09" });
    expect(preview.payloadError).toBeNull();
    expect(preview.balance.balanced).toBe(true);
    expect(prepared?.payload).toMatchObject({
      date: "2026-09-30",
      journal_id: 1,
      label: "Opencell PCA 2026-09",
      piece_number: "OPENCELL-PCA-2026-09",
    });
    const lines = prepared?.payload.ledger_entry_lines ?? [];
    expect(lines.map((l) => l.ledger_account_id)).toEqual([10, 12]);
    expect(lines[0].debit).toBe(lines[1].credit);
    expect(prepared?.analytics).toEqual([100, null]);
  });

  it("refuse de générer si le brouillon est bloquant", async () => {
    const run = runDraft("PCA", "2026-09", { rows: [{ Client: "X", "Montant HT": "abc" }], revision: 1 });
    await expect(prepareEntry(null, run, { type: "PCA", month: "2026-09" })).rejects.toThrow(
      "contrôles bloquants",
    );
  });

  it("garde-fous : lecture seule / simulation par défaut, écriture seulement si tout est levé", () => {
    expect(writeGuard(fakeClient(new FakePennylane())).writesEnabled).toBe(false);
    expect(writeGuard(fakeClient(new FakePennylane(), { readOnly: false })).reason).toContain("simulation");
    const enabled = writeGuard(fakeClient(new FakePennylane(), { readOnly: false, dryRun: false }));
    expect(enabled).toEqual({ writesEnabled: true, reason: null });
    expect(() => validatePennylaneConfig(fakeClient(new FakePennylane()).config, true)).toThrow();
  });

  it("publie une fois, puis bloque la republication (registre et écriture distante)", async () => {
    const db = await createTestDb();
    const api = new FakePennylane();
    const client = fakeClient(api, { readOnly: false, dryRun: false });
    const run = runDraft("PCA", "2026-09", { rows: PCA_ROWS, revision: 1 });
    const { prepared } = await prepareEntry(client, run, { type: "PCA", month: "2026-09" });
    if (!prepared) throw new Error("préparation attendue");
    const registry = dbPublicationRegistry(db);
    const options = {
      client,
      registry,
      prepared,
      approved: true,
      actor: "marcel@bios.fr",
      baseUrl: client.config.baseUrl,
      limits: { maxRequests: 100, maxSeconds: 30 },
      assertWritable: () => validatePennylaneConfig(client.config, true),
    };
    let result = await publishStep(options);
    while (result.status === "in_progress") result = await publishStep(options);
    expect(result.status).toBe("published");
    expect(api.requests.filter((r) => r.method === "POST")).toHaveLength(1);

    const again = await publishStep(options);
    expect(again.status).toBe("already_published");
    expect(api.requests.filter((r) => r.method === "POST")).toHaveLength(1);

    const check = await checkEntry(db, client, null, { type: "PCA", month: "2026-09" });
    expect(check.blocked).toBe(true);
    expect(check.existing).toHaveLength(1);
    expect(check.registry?.status).toBe("complete");
  });

  it("n'écrit rien tant que le connecteur est en lecture seule", async () => {
    const api = new FakePennylane();
    const client = fakeClient(api);
    const run = runDraft("PCA", "2026-09", { rows: PCA_ROWS, revision: 1 });
    const { prepared } = await prepareEntry(client, run, { type: "PCA", month: "2026-09" });
    if (!prepared) throw new Error("préparation attendue");
    await expect(
      publishStep({
        client,
        registry: dbPublicationRegistry(await createTestDb()),
        prepared,
        approved: true,
        actor: "a",
        baseUrl: client.config.baseUrl,
        limits: { maxRequests: 10, maxSeconds: 5 },
        assertWritable: () => validatePennylaneConfig(client.config, true),
      }),
    ).rejects.toThrow("lecture seule");
    expect(api.requests.filter((r) => r.method !== "GET")).toHaveLength(0);
  });
});
