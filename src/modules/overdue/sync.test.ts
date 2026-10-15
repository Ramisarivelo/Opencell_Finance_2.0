import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { overdueCorrection, overduePaymentDate, overdueSyncState } from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import { PennylaneClient } from "@/lib/integrations/pennylane/client";
import { FAKE_COMPANY, FAKE_CONFIG, FakePennylaneBackend } from "@/lib/integrations/pennylane/overdue-fake";
import { loadOverdueView } from "./queries";
import { type BatchResult, type SyncReader, syncOnce } from "./sync";
import { getSyncState } from "./sync-store";
import { validatePaymentDates } from "./validation";

const COMPANY = FAKE_COMPANY.id;
const ACTOR = "marie@opencell.example";

let db: Db;
let clockMs: number;
let backend: FakePennylaneBackend;
let reader: SyncReader;
let today: string;

const clock = () => new Date(clockMs);
const advance = (minutes: number) => {
  clockMs += minutes * 60_000;
};

beforeEach(async () => {
  db = await createTestDb();
  clockMs = Date.parse("2026-10-15T08:00:00.000Z");
  today = "2026-10-15";
  backend = new FakePennylaneBackend(clock);
  backend.pageSize = 2;
  backend.addCustomer(101, "Orange Business");
  backend.addCustomer(102, "SFR Entreprises");
  reader = new PennylaneClient({ config: FAKE_CONFIG, fetch: backend.fetch, backoffMs: 0 });
  // 3 factures échues, 1 payée, 1 à échoir
  backend.addInvoice({ customerId: 101, issued: "2026-07-01", due: "2026-08-01", lines: [["120", "20"]] });
  backend.addInvoice({
    customerId: 102,
    issued: "2026-08-01",
    due: "2026-09-01",
    lines: [
      ["60", "10"],
      ["60", "10"],
    ],
  });
  backend.addInvoice({
    customerId: 101,
    issued: "2026-09-01",
    due: "2026-10-01",
    lines: [["300", "50"]],
    remaining: "100",
  });
  backend.addInvoice({
    customerId: 101,
    issued: "2026-06-01",
    due: "2026-07-01",
    lines: [["80", "0"]],
    status: "paid",
  });
  backend.addInvoice({
    customerId: 102,
    issued: "2026-10-01",
    due: "2026-11-15",
    lines: [["90", "0"]],
    status: "upcoming",
  });
});

/** Boucle de lots comme le navigateur (petits lots pour exercer la reprise). */
async function sync(options: { full?: boolean } = {}): Promise<{ batches: number; last: BatchResult }> {
  let batches = 0;
  let resume = false;
  for (;;) {
    const result = await syncOnce(db, reader, {
      companyId: COMPANY,
      actor: ACTOR,
      today,
      full: options.full && !resume,
      resume,
      budget: { maxPages: 1, maxInvoices: 2 },
      now: clock,
    });
    batches += 1;
    resume = true;
    if (result.complete) return { batches, last: result as BatchResult };
    if (batches > 50) throw new Error("boucle");
  }
}

const view = () => loadOverdueView(db, COMPANY, today, clockMs);

describe("première synchronisation (complète)", () => {
  it("liste toutes les factures échues et ouvertes, en plusieurs lots reprenables", async () => {
    const { batches, last } = await sync();
    expect(batches).toBeGreaterThan(2);
    expect(last.stats).toMatchObject({ mode: "full", added: 3, updated: 0, dropped: 0 });
    const { rows, sync: info } = await view();
    expect(rows.map((r) => r.invoiceNumber).sort()).toHaveLength(3);
    expect(rows.every((r) => r.treatment === "À traiter")).toBe(true);
    expect(rows.every((r) => !r.isNew)).toBe(true); // 1re synchronisation : aucune « Nouvelle »
    expect(rows.find((r) => r.remaining === "100.00")?.total).toBe("300.00");
    expect(rows.find((r) => r.customer === "SFR Entreprises")?.lines).toHaveLength(2);
    expect(info.lastSyncAt).toBe(new Date(clockMs).toISOString());
    expect((await getSyncState(db, COMPANY))?.status).toBe("idle");
  });

  it("envoie les filtres côté serveur (échéance, statut)", async () => {
    await sync();
    const list = backend.requests.find((r) => r.path === "/customer_invoices");
    const clauses = JSON.parse(list?.params.filter ?? "[]");
    expect(clauses).toContainEqual({ field: "deadline", operator: "lt", value: today });
    expect(clauses.some((c: { field: string }) => c.field === "status")).toBe(true);
  });

  it("repasse sans filtre statut si Pennylane le refuse (contrôle local conservé)", async () => {
    backend.rejectStatusFilter = true;
    const { last } = await sync();
    expect(last.stats?.added).toBe(3);
  });
});

describe("synchronisation incrémentale", () => {
  beforeEach(async () => {
    await sync();
    backend.requests.length = 0;
    advance(10);
  });

  it("une nouvelle facture échue arrive « À traiter » et « Nouvelle », sans relire les autres", async () => {
    const id = backend.addInvoice({
      customerId: 102,
      issued: "2026-09-10",
      due: "2026-10-05",
      lines: [["50", "0"]],
    });
    const { last } = await sync();
    expect(last.stats).toMatchObject({ mode: "incremental", added: 1, updated: 0, dropped: 0 });
    const { rows } = await view();
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ invoiceId: id, treatment: "À traiter", isNew: true });
    // aucune lecture de lignes pour les factures inchangées
    const lineReads = backend.requests.filter((r) => r.path.endsWith("/invoice_lines"));
    expect(lineReads.map((r) => r.path)).toEqual([`/customer_invoices/${id}/invoice_lines`]);
  });

  it("une facture payée disparaît de la liste", async () => {
    backend.markPaid("5001");
    const { last } = await sync();
    expect(last.stats?.dropped).toBe(1);
    expect((await view()).rows.map((r) => r.invoiceId)).not.toContain("5001");
  });

  it("une facture modifiée est mise à jour (solde) et son détail est conservé", async () => {
    backend.setRemaining("5003", "40");
    const { last } = await sync();
    expect(last.stats).toMatchObject({ added: 0, updated: 1, dropped: 0 });
    const row = (await view()).rows.find((r) => r.invoiceId === "5003");
    expect(row?.remaining).toBe("40.00");
    expect(backend.requests.filter((r) => r.path.endsWith("/invoice_lines"))).toHaveLength(0);
  });

  it("une facture devenue échue sans modification est détectée (passage du temps)", async () => {
    // 5005 : échéance au 15/11 ; le lendemain du 15/11 elle devient échue sans être modifiée
    today = "2026-11-16";
    advance(60 * 24 * 30);
    const { last } = await sync();
    expect(last.stats?.added).toBe(1);
    expect((await view()).rows.map((r) => r.invoiceId)).toContain("5005");
  });

  it("une facture supprimée dans Pennylane est retirée (journal de modifications)", async () => {
    backend.remove("5002");
    const { last } = await sync();
    expect(last.stats?.dropped).toBe(1);
    expect((await view()).rows.map((r) => r.invoiceId)).not.toContain("5002");
  });

  it("report d'échéance dans le futur : la facture sort des retards", async () => {
    backend.setDeadline("5001", "2026-12-01");
    const { last } = await sync();
    expect(last.stats?.dropped).toBe(1);
  });

  it("conserve le statut Traité et la date validée d'une facture inchangée", async () => {
    await validatePaymentDates(db, {
      companyId: COMPANY,
      actor: ACTOR,
      items: [
        {
          invoiceId: "5001",
          expectedDate: "2026-10-30",
          expectedRevision: 0,
          origin: "manual",
          ruleDays: null,
        },
      ],
      now: clock(),
    });
    backend.addInvoice({ customerId: 101, issued: "2026-09-10", due: "2026-10-05", lines: [["50", "0"]] });
    await sync();
    const row = (await view()).rows.find((r) => r.invoiceId === "5001");
    expect(row).toMatchObject({ treatment: "Traité", expectedDate: "2026-10-30", revision: 1 });
  });

  it("garde la table Power BI alignée : facture soldée = lignes closed, solde modifié = mis à jour", async () => {
    await validatePaymentDates(db, {
      companyId: COMPANY,
      actor: ACTOR,
      items: [
        {
          invoiceId: "5001",
          expectedDate: "2026-10-30",
          expectedRevision: 0,
          origin: "manual",
          ruleDays: null,
        },
        {
          invoiceId: "5003",
          expectedDate: "2026-11-30",
          expectedRevision: 0,
          origin: "manual",
          ruleDays: null,
        },
      ],
      now: clock(),
    });
    backend.markPaid("5001");
    backend.setRemaining("5003", "40");
    await sync();
    const rows = await db.select().from(overduePaymentDate);
    expect(rows.filter((r) => r.pennylaneInvoiceId === "5001").every((r) => r.status === "closed")).toBe(
      true,
    );
    const open = rows.find((r) => r.pennylaneInvoiceId === "5003");
    expect(open).toMatchObject({ status: "validated", invoiceRemaining: "40.00", validatedBy: ACTOR });
    // la date validée survit à la fermeture
    expect(
      (await db.select().from(overdueCorrection).where(eq(overdueCorrection.invoiceId, "5001"))).length,
    ).toBe(1);
  });
});

describe("resynchronisation complète", () => {
  it("retire ce qui n'est plus en retard et n'en rajoute pas deux fois", async () => {
    await sync();
    backend.markPaid("5002");
    advance(1);
    const { last } = await sync({ full: true });
    expect(last.stats).toMatchObject({ mode: "full", added: 0, dropped: 1 });
    expect((await view()).rows).toHaveLength(2);
    const state = await getSyncState(db, COMPANY);
    expect(state?.lastFullSyncAt).not.toBeNull();
  });
});

describe("reprise", () => {
  it("poursuit l'exécution enregistrée après une coupure", async () => {
    const first = await syncOnce(db, reader, {
      companyId: COMPANY,
      actor: ACTOR,
      today,
      budget: { maxPages: 1, maxInvoices: 1 },
      now: clock,
    });
    expect(first.complete).toBe(false);
    expect((await db.select().from(overdueSyncState))[0].status).toBe("running");
    const { last } = await sync(); // repart de `resume` : rejoint l'exécution
    expect(last.stats?.added).toBe(3);
  });
});
