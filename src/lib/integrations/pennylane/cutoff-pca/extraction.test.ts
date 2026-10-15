import { describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { FakePennylane } from "../../../../../scripts/dev-pennylane/api";
import { fakeReader } from "../test-support";
import { advancePca, DEFAULT_PCA_LIMITS, listFilter, newPcaState, type PcaJobState } from "./extraction";

const MONTH = "2026-09";
const CLOSING = "2026-09-30";

async function runAll(
  api: FakePennylane,
  db: Awaited<ReturnType<typeof createTestDb>>,
  options: {
    limits?: { maxSeconds: number; maxRequests: number };
    issuedMonths?: number;
    delayMs?: number;
  } = {},
) {
  const reader = fakeReader(api, { delayMs: options.delayMs });
  let state: PcaJobState = newPcaState({
    company: "mock-company",
    month: MONTH,
    closingDate: CLOSING,
    issuedMonths: options.issuedMonths,
  });
  let batches = 0;
  while (state.phase !== "done") {
    const outcome = await advancePca({
      db,
      reader,
      state,
      limits: options.limits ?? { ...DEFAULT_PCA_LIMITS, maxSeconds: 60 },
      perSecond: 10_000,
    });
    if (outcome.error) throw new Error(outcome.error);
    state = outcome.state;
    batches++;
    if (batches > 500) throw new Error("boucle infinie");
  }
  return { state, batches, reader };
}

describe("extraction PCA depuis les factures clients Pennylane", () => {
  it("filtre la liste côté serveur par date d'émission", () => {
    const state = newPcaState({ company: "c", month: MONTH, closingDate: CLOSING, issuedMonths: 36 });
    expect(JSON.parse(listFilter(state))).toEqual([
      { field: "date", operator: "lteq", value: "2026-09-30" },
      { field: "date", operator: "gteq", value: "2023-09-01" },
    ]);
    expect(JSON.parse(listFilter({ closingDate: CLOSING, issuedFrom: null }))).toHaveLength(1);
  });

  it("extrait les lignes PCA, met en quarantaine les périodes illisibles et exclut les mensuelles", async () => {
    const api = new FakePennylane();
    const { state } = await runAll(api, await createTestDb());
    const listRequests = api.requests.filter((r) => r.path.endsWith("/customer_invoices"));
    expect(listRequests.length).toBeGreaterThan(0);
    for (const request of listRequests) expect(request.query.filter).toContain("lteq");
    const summary = state.summary;
    expect(summary).not.toBeNull();
    expect(summary?.counts.eligible).toBe(state.rows.length);
    expect(state.rows.length).toBeGreaterThan(10);
    expect(summary?.counts.monthly_excluded).toBeGreaterThan(0);
    expect(summary?.counts.quarantine).toBeGreaterThan(0);
    expect(summary?.quarantine.some((q) => q.Libellé === "Formation sur site")).toBe(true);
    for (const row of state.rows) {
      expect(row["Date fin"] && row["Date fin"] > CLOSING).toBe(true);
      expect(row.Client).toBeTruthy();
      expect(row["Code analytique"]).toMatch(/^[A-Z]+-FR-/);
      expect(row.Compte).toBe("706");
    }
  });

  it("limite les appels : une page de lignes par facture, catégories seulement pour les candidates, clients en lot", async () => {
    const api = new FakePennylane();
    const { state } = await runAll(api, await createTestDb());
    const counts = api.countByPath();
    const invoices = state.summary?.invoices ?? 0;
    expect(counts["GET /customer_invoices/:id/invoice_lines"]).toBe(invoices);
    // Catégories : uniquement les factures qui ont encore une ligne candidate.
    const withCategories = counts["GET /customer_invoices/:id/categories"] ?? 0;
    expect(withCategories).toBeGreaterThan(0);
    expect(withCategories).toBeLessThan(invoices);
    expect(counts["GET /customers"]).toBe(1);
    expect(counts["GET /customers/:id"]).toBeUndefined();
    // Référentiel analytique mis en cache : au plus un détail par catégorie et par famille.
    expect(counts["GET /categories/:id"] ?? 0).toBeLessThanOrEqual(5);
    expect(counts["GET /category_groups/:id"] ?? 0).toBeLessThanOrEqual(2);
  });

  it("borne le parallélisme (plusieurs appels en vol, jamais plus de 6)", async () => {
    const api = new FakePennylane();
    const { reader } = await runAll(api, await createTestDb(), { delayMs: 4 });
    expect(reader.inFlight.max).toBeGreaterThan(1);
    expect(reader.inFlight.max).toBeLessThanOrEqual(6);
  });

  it("reprend par lots bornés avec le même résultat que l'exécution continue", async () => {
    const full = await runAll(new FakePennylane(), await createTestDb());
    const batched = await runAll(new FakePennylane(), await createTestDb(), {
      limits: { maxSeconds: 60, maxRequests: 8 },
    });
    expect(batched.batches).toBeGreaterThan(full.batches);
    expect(batched.state.rows).toEqual(full.state.rows);
    expect(batched.state.summary?.counts).toEqual(full.state.summary?.counts);
  });

  it("réutilise le cache Neon : aucune relecture de lignes à la seconde extraction", async () => {
    const db = await createTestDb();
    const api = new FakePennylane();
    const first = await runAll(api, db);
    api.requests.length = 0;
    const second = await runAll(api, db);
    const counts = api.countByPath();
    expect(counts["GET /customer_invoices/:id/invoice_lines"]).toBeUndefined();
    expect(counts["GET /customer_invoices/:id/categories"]).toBeUndefined();
    expect(second.state.rows).toEqual(first.state.rows);
  });

  it("restreint la fenêtre d'émission", async () => {
    const api = new FakePennylane();
    const wide = await runAll(api, await createTestDb(), { issuedMonths: 0 });
    const narrow = await runAll(new FakePennylane(), await createTestDb(), { issuedMonths: 6 });
    expect((narrow.state.summary?.invoices ?? 0) < (wide.state.summary?.invoices ?? 0)).toBe(true);
  });
});
