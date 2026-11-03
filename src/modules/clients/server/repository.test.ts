import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { createTestDb } from "@/lib/db/testing";
import { EMPTY_REFERENCE } from "@/modules/billing/engine/reference/invoice-reference";
import { resolveLineProfile } from "@/modules/billing/engine/reference/reclassify";
import type { SeedBatch } from "../core/seed";
import type { BillingLineInput, CustomerInput } from "../core/types";
import {
  addAlias,
  applySeed,
  ClientError,
  createCustomer,
  deleteCustomer,
  deleteLine,
  loadCustomer,
  loadCustomers,
  loadHistory,
  loadNameIndex,
  loadReferentialCompletions,
  mergeCustomers,
  removeAlias,
  resolveCustomerId,
  saveBillingCompletion,
  saveLine,
  updateCustomer,
} from "./repository";

const ME = "marcel@example.com";
const input = (over: Partial<CustomerInput> = {}): CustomerInput => ({
  name: "Acme",
  status: "active",
  billableCustomerId: null,
  country: null,
  shortCode: null,
  groupName: null,
  currency: "EUR",
  vatRate: "20",
  vatRegime: null,
  paymentDelayDays: null,
  pennylaneCustomerId: null,
  notes: null,
  ...over,
});
const lineInput = (over: Partial<BillingLineInput> = {}): BillingLineInput => ({
  kind: "mrr",
  projectCode: "LIC-1",
  projectName: null,
  product: "Licence",
  frequency: "Quarterly",
  vatRate: null,
  firstBillingDate: "2026-01-15",
  paymentDelayDays: null,
  revenueCategory: null,
  dealStatus: null,
  status: "active",
  notes: null,
  ...over,
});
const code = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error instanceof ClientError ? error.code : String(error);
  }
  return null;
};

describe("fiches client", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("crée, normalise la TVA et journalise", async () => {
    const id = await createCustomer(db, input({ vatRate: "20 %" }), ME);
    const c = await loadCustomer(db, id);
    expect(c).toMatchObject({ name: "Acme", vatRate: "0.2", currency: "EUR", status: "active" });
    const history = await loadHistory(db);
    expect(history[0]).toMatchObject({ module: "clients", action: "customer.create", actor: ME });
  });

  it("refuse un nom vide, un doublon (casse ou accents) et une TVA illisible", async () => {
    await createCustomer(db, input(), ME);
    expect(await code(createCustomer(db, input({ name: "  " }), ME))).toBe("NAME_REQUIRED");
    expect(await code(createCustomer(db, input({ name: "ACMÉ" }), ME))).toBe("NAME_EXISTS");
    expect(await code(createCustomer(db, input({ name: "acme" }), ME))).toBe("NAME_EXISTS");
    expect(await code(createCustomer(db, input({ name: "Autre", vatRate: "abc" }), ME))).toBe("VAT_INVALID");
  });

  it("renommer garde l'ancien nom comme alias résolvable", async () => {
    const id = await createCustomer(db, input(), ME);
    await updateCustomer(db, id, input({ name: "Acme Corp" }), ME);
    expect(await resolveCustomerId(db, "Acme")).toBe(id);
    expect(await resolveCustomerId(db, "acme corp")).toBe(id);
    const c = await loadCustomer(db, id);
    expect(c?.aliases.map((a) => a.alias)).toEqual(["Acme"]);
  });

  it("détecte une modification concurrente", async () => {
    const id = await createCustomer(db, input(), ME);
    const c = await loadCustomer(db, id);
    await updateCustomer(db, id, input({ notes: "a" }), ME, c?.updatedAt ?? null);
    expect(await code(updateCustomer(db, id, input({ notes: "b" }), ME, c?.updatedAt ?? null))).toBe("STALE");
  });

  it("alias : un nom ne désigne qu'un client", async () => {
    const a = await createCustomer(db, input({ name: "A" }), ME);
    const b = await createCustomer(db, input({ name: "B" }), ME);
    await addAlias(db, a, "Alpha", "manual", ME);
    expect(await code(addAlias(db, b, "alpha", "manual", ME))).toBe("ALIAS_EXISTS");
    expect(await code(createCustomer(db, input({ name: "ALPHA" }), ME))).toBe("NAME_EXISTS");
    const alias = (await loadCustomer(db, a))?.aliases[0];
    await removeAlias(db, alias?.id ?? "", ME);
    expect(await resolveCustomerId(db, "Alpha")).toBeNull();
  });

  it("lignes : unicité par type, code projet et produit", async () => {
    const id = await createCustomer(db, input(), ME);
    const lineId = await saveLine(db, id, lineInput(), ME);
    expect(await code(saveLine(db, id, lineInput(), ME))).toBe("LINE_EXISTS");
    await saveLine(db, id, lineInput({ kind: "ps" }), ME);
    await saveLine(db, id, lineInput({ frequency: "Annual" }), ME, lineId);
    const c = await loadCustomer(db, id);
    expect(c?.lines).toHaveLength(2);
    expect(c?.lines.find((l) => l.id === lineId)?.frequency).toBe("Annual");
    await deleteLine(db, lineId, ME);
    expect((await loadCustomer(db, id))?.lines).toHaveLength(1);
  });

  it("projette le référentiel vers les compléments de facturation", async () => {
    const holding = await createCustomer(db, input({ name: "Acme Holding" }), ME);
    const id = await createCustomer(db, input({ billableCustomerId: holding, paymentDelayDays: 45 }), ME);
    await addAlias(db, id, "ACME SAS", "mrr", ME);
    await saveLine(db, id, lineInput({ vatRate: "0" }), ME);
    const out = await loadReferentialCompletions(db);
    expect(out["lic 1|acme sas"].values).toMatchObject({
      billableCustomer: "Acme Holding",
      vatRate: "0",
      paymentDelayDays: 45,
      billingMode: "Quarterly",
      anchorDate: "2026-01-15",
    });
    expect(out["|acme"].values.vatRate).toBe("0.2");
  });

  it("fusionne : alias, lignes (sans doublon), liens client facturé", async () => {
    const keep = await createCustomer(db, input({ name: "Acme", vatRate: null }), ME);
    const drop = await createCustomer(db, input({ name: "Acme SAS", paymentDelayDays: 30 }), ME);
    const other = await createCustomer(db, input({ name: "Filiale", billableCustomerId: drop }), ME);
    await addAlias(db, drop, "ACME FR", "manual", ME);
    await saveLine(db, keep, lineInput({ firstBillingDate: null }), ME);
    await saveLine(db, drop, lineInput({ firstBillingDate: "2026-02-01" }), ME);
    await saveLine(db, drop, lineInput({ product: "Support" }), ME);
    expect(await code(mergeCustomers(db, keep, keep, ME))).toBe("MERGE_SELF");
    await mergeCustomers(db, drop, keep, ME);
    const merged = await loadCustomer(db, keep);
    expect(await loadCustomer(db, drop)).toBeNull();
    expect(merged).toMatchObject({ vatRate: "0.2", paymentDelayDays: 30 });
    expect(merged?.aliases.map((a) => a.alias).sort()).toEqual(["ACME FR", "Acme SAS"]);
    expect(merged?.lines).toHaveLength(2);
    expect(merged?.lines.find((l) => l.product === "Licence")?.firstBillingDate).toBe("2026-02-01");
    expect((await loadCustomer(db, other))?.billableCustomerId).toBe(keep);
    expect(await resolveCustomerId(db, "acme sas")).toBe(keep);
  });

  it("supprime une fiche avec ses alias et lignes", async () => {
    const id = await createCustomer(db, input(), ME);
    await addAlias(db, id, "Alpha", "manual", ME);
    await saveLine(db, id, lineInput(), ME);
    await deleteCustomer(db, id, ME);
    expect(await loadCustomers(db)).toEqual([]);
    expect((await loadNameIndex(db)).size).toBe(0);
  });
});

describe("amorçage", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });
  const batch = (over: Partial<SeedBatch["customers"][number]> = {}): SeedBatch => ({
    source: "fact_revenue",
    customers: [
      {
        name: "Acme",
        billableName: "Acme Holding",
        vatRate: "0.2",
        paymentDelayDays: 40,
        aliases: [],
        lines: [
          {
            kind: "mrr",
            projectCode: "LIC-1",
            projectName: "Projet A",
            product: "Licence",
            frequency: "Quarterly",
            vatRate: "0.2",
            firstBillingDate: "2025-10-01",
            paymentDelayDays: null,
            revenueCategory: "Licensing",
            dealStatus: null,
          },
        ],
        ...over,
      },
    ],
  });

  it("crée clients, client facturé, ligne et journal", async () => {
    const stats = await applySeed(db, [batch()], ME);
    expect(stats).toMatchObject({ customersCreated: 2, linesCreated: 1, customersUpdated: 0 });
    const all = await loadCustomers(db);
    const acme = all.find((c) => c.name === "Acme");
    expect(acme).toMatchObject({
      vatRate: "0.2",
      paymentDelayDays: 40,
      billableCustomerName: "Acme Holding",
    });
    expect(acme?.lines[0]).toMatchObject({ projectCode: "LIC-1", firstBillingDate: "2025-10-01" });
    expect((await loadHistory(db))[0].action).toBe("seed.apply");
  });

  it("est idempotent et n'écrase jamais une valeur saisie", async () => {
    await applySeed(db, [batch()], ME);
    const id = (await resolveCustomerId(db, "Acme")) ?? "";
    await updateCustomer(db, id, input({ vatRate: "0", paymentDelayDays: 10 }), ME);
    const again = await applySeed(db, [batch({ vatRate: "0.2" })], ME);
    expect(again).toMatchObject({ customersCreated: 0, linesCreated: 0 });
    const acme = await loadCustomer(db, id);
    expect(acme).toMatchObject({ vatRate: "0", paymentDelayDays: 10 });
  });

  it("complète les champs vides avec un second lot, le premier lot gardant la priorité", async () => {
    await applySeed(db, [batch({ vatRate: null, paymentDelayDays: null, billableName: null })], ME);
    const second: SeedBatch = {
      source: "mrr",
      customers: [
        {
          name: "ACME",
          billableName: null,
          vatRate: "0",
          paymentDelayDays: 25,
          aliases: [],
          lines: [
            {
              ...batch().customers[0].lines[0],
              frequency: "Annual",
              firstBillingDate: "2030-01-01",
              dealStatus: "Signed",
            },
          ],
        },
      ],
    };
    await applySeed(db, [second], ME);
    const acme = (await loadCustomers(db)).find((c) => c.name === "Acme");
    expect(acme).toMatchObject({ vatRate: "0", paymentDelayDays: 25 });
    expect(acme?.lines[0]).toMatchObject({
      frequency: "Quarterly",
      firstBillingDate: "2025-10-01",
      dealStatus: "Signed",
    });
  });

  it("rattache à la fiche existante par alias et signale les alias déjà pris", async () => {
    const a = await createCustomer(db, input({ name: "Acme" }), ME);
    const b = await createCustomer(db, input({ name: "Beta" }), ME);
    await addAlias(db, a, "ACME SAS", "manual", ME);
    const stats = await applySeed(
      db,
      [
        {
          source: "import",
          customers: [
            {
              ...batch().customers[0],
              name: "Acme SAS",
              billableName: null,
              aliases: ["Beta", "Acme France"],
              lines: [],
            },
          ],
        },
      ],
      ME,
    );
    expect(stats.customersCreated).toBe(0);
    expect(stats.aliasesAdded).toBe(1);
    expect(stats.aliasConflicts).toEqual(["Beta"]);
    expect(await resolveCustomerId(db, "acme france")).toBe(a);
    expect(await resolveCustomerId(db, "beta")).toBe(b);
  });

  it("avec `overwrite`, l'import remplace les valeurs existantes", async () => {
    await applySeed(db, [batch()], ME);
    const incoming = batch({ vatRate: "0", paymentDelayDays: 60 });
    incoming.customers[0].lines[0] = { ...incoming.customers[0].lines[0], frequency: "Annual" };
    await applySeed(db, [{ ...incoming, source: "import" }], ME, { overwrite: true });
    const acme = (await loadCustomers(db)).find((c) => c.name === "Acme");
    expect(acme).toMatchObject({ vatRate: "0", paymentDelayDays: 60 });
    expect(acme?.lines[0].frequency).toBe("Annual");
  });

  it("une ligne sans produit (classeur de référence) adopte le produit des factures, sans doublon", async () => {
    const bare = batch();
    bare.customers[0].lines = [
      { ...bare.customers[0].lines[0], product: "", frequency: null, firstBillingDate: null },
    ];
    await applySeed(db, [{ ...bare, source: "import" }], ME);
    await applySeed(db, [batch()], ME);
    let lines = (await loadCustomers(db)).find((c) => c.name === "Acme")?.lines ?? [];
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      product: "Licence",
      frequency: "Quarterly",
      firstBillingDate: "2025-10-01",
    });
    // Rejouer le classeur ne recrée pas de ligne sans produit.
    await applySeed(db, [{ ...bare, source: "import" }], ME);
    lines = (await loadCustomers(db)).find((c) => c.name === "Acme")?.lines ?? [];
    expect(lines).toHaveLength(1);
    expect(lines[0].product).toBe("Licence");
  });

  it("traite plusieurs milliers de lignes en une transaction", async () => {
    const customers = Array.from({ length: 1500 }, (_, i) => ({
      ...batch().customers[0],
      name: `Client ${i}`,
      billableName: i % 3 === 0 ? `Facturé ${i % 50}` : null,
    }));
    const stats = await applySeed(db, [{ source: "fact_revenue", customers }], ME);
    expect(stats.customersCreated).toBe(1500 + 50);
    expect(stats.linesCreated).toBe(1500);
    expect((await loadCustomers(db)).length).toBe(1550);
  }, 60_000);
});

describe("Base de facturation", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("« Points à compléter » écrit dans le référentiel et le moteur relit la saisie", async () => {
    await saveBillingCompletion(db, {
      projectCode: "NEW-FR-API",
      customer: "Nouveau client",
      actor: ME,
      values: {
        billableCustomer: "Nouveau Holding",
        vatRate: "0.2",
        paymentDelayDays: 45,
        billingMode: "Quarterly",
        anchorDate: "2026-12-01",
        revenueSubCategory: "Licence",
        revenueCategory: "Licensing",
      },
    });
    const all = await loadCustomers(db);
    const created = all.find((c) => c.name === "Nouveau client");
    expect(created).toMatchObject({
      vatRate: "0.2",
      paymentDelayDays: 45,
      billableCustomerName: "Nouveau Holding",
    });
    expect(created?.lines[0]).toMatchObject({
      kind: "mrr",
      projectCode: "NEW-FR-API",
      product: "Licence",
      frequency: "Quarterly",
      firstBillingDate: "2026-12-01",
    });
    expect((await loadHistory(db)).map((h) => h.action)).toContain("completion.save");

    // Le moteur de reclassement lit la saisie (sans aucune facture), y compris pour une autre ligne du client.
    const manual = await loadReferentialCompletions(db);
    const profile = resolveLineProfile(
      { kind: "licensing", customer: "Nouveau client", projectCode: "NEW-FR-API", subCategory: "Licence" },
      EMPTY_REFERENCE,
      manual,
    );
    expect(profile.fields.vatRate).toEqual({ value: "0.2", source: "manual" });
    expect(profile.fields.billableCustomer).toEqual({ value: "Nouveau Holding", source: "manual" });
    expect(profile.manual).toMatchObject({
      billingMode: "Quarterly",
      anchorDate: "2026-12-01",
      paymentDelayDays: 45,
    });
    const other = resolveLineProfile(
      { kind: "licensing", customer: "Nouveau client", projectCode: "AUTRE-CODE", subCategory: null },
      EMPTY_REFERENCE,
      manual,
    );
    expect(other.fields.vatRate).toEqual({ value: "0.2", source: "manual" });
    expect(other.manual?.billingMode).toBeUndefined();
  });

  it("une TVA différente de celle du client devient celle de la ligne ; une facture garde la priorité", async () => {
    await saveBillingCompletion(db, {
      projectCode: "A-1",
      customer: "Acme",
      actor: ME,
      values: { vatRate: "0.2" },
    });
    await saveBillingCompletion(db, {
      projectCode: "A-2",
      customer: "ACME",
      actor: ME,
      values: { vatRate: "0" },
    });
    const acme = (await loadCustomers(db)).find((c) => c.name === "Acme");
    expect(acme?.vatRate).toBe("0.2");
    expect(acme?.lines.find((l) => l.projectCode === "A-2")?.vatRate).toBe("0");
    expect(acme?.lines.find((l) => l.projectCode === "A-1")?.vatRate).toBeNull();
    const manual = await loadReferentialCompletions(db);
    const input = { kind: "licensing" as const, customer: "Acme", subCategory: null };
    expect(
      resolveLineProfile({ ...input, projectCode: "A-2" }, EMPTY_REFERENCE, manual).fields.vatRate.value,
    ).toBe("0");
    expect(
      resolveLineProfile({ ...input, projectCode: "A-1" }, EMPTY_REFERENCE, manual).fields.vatRate.value,
    ).toBe("0.2");
  });
});
