import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import type { Db } from "@/lib/db";
import {
  auditLog,
  billingCompletion,
  legacyCustomer,
  legacyCustomerAlias,
  legacyCustomerBillingLine,
  mrr,
  mrrLine,
  mrrPsRow,
  mrrScenario,
  mrrVersion,
} from "@/lib/db/schema";
import { createTestDb } from "@/lib/db/testing";
import { EMPTY_REFERENCE } from "@/modules/billing/engine/reference/invoice-reference";
import { resolveLineProfile } from "@/modules/billing/engine/reference/reclassify";
import type { DimensionData } from "../core/dimension";
import { buildReferentialSeed } from "../core/model";
import type { ReferentialSeed } from "../core/seed";
import type { BillableInput, EndCustomerInput, LineIdentityInput } from "../core/types";
import {
  addAlias,
  applySeed,
  ClientError,
  createBillable,
  createEndCustomer,
  createLine,
  deleteBillable,
  deleteEndCustomer,
  deleteLine,
  loadEndNameIndex,
  loadHistory,
  loadLineRows,
  loadReferentialCatalog,
  loadReferentialCompletions,
  loadReferentialVat,
  loadRows,
  mergeBillables,
  mergeEndCustomers,
  patchLines,
  removeAlias,
  resolveBillableId,
  resolveEndCustomerId,
  saveBillingCompletion,
  updateBillable,
  updateEndCustomer,
  updateLineIdentity,
} from "./repository";
import { readCompletionRows, readLegacy, readMrrRows } from "./sources";

const ME = "marcel@example.com";
const endInput = (over: Partial<EndCustomerInput> = {}): EndCustomerInput => ({
  name: "IDFm",
  status: "active",
  shortCode: "idf",
  groupName: null,
  country: null,
  billableCustomerId: null,
  notes: null,
  ...over,
});
const billInput = (over: Partial<BillableInput> = {}): BillableInput => ({
  name: "Worldline",
  legalName: null,
  status: "active",
  pennylaneCustomerId: null,
  country: null,
  city: null,
  currency: "EUR",
  vatRate: "20",
  vatRegime: null,
  paymentDelayDays: null,
  notes: null,
  ...over,
});
const identity = (endCustomerId: string, over: Partial<LineIdentityInput> = {}): LineIdentityInput => ({
  endCustomerId,
  kind: "mrr",
  longCode: "SUIDF-FR-XXX",
  projectCode: null,
  projectName: null,
  product: "Licence",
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

describe("clients finaux et clients facturés : deux rôles distincts", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("crée, normalise (code court en majuscules, TVA en ratio) et journalise", async () => {
    const billable = await createBillable(db, billInput({ vatRate: "20 %" }), ME);
    const id = await createEndCustomer(db, endInput({ billableCustomerId: billable }), ME);
    const rows = await loadRows(db);
    expect(rows.billables[0]).toMatchObject({ name: "Worldline", vatRate: "0.2", currency: "EUR" });
    expect(rows.ends[0]).toMatchObject({ id, shortCode: "IDF", billableId: billable });
    expect((await loadHistory(db)).map((h) => h.action)).toEqual(
      expect.arrayContaining(["end.create", "billable.create"]),
    );
  });

  it("un même nom peut désigner un client final ET un client facturé (rôles séparés)", async () => {
    await createEndCustomer(db, endInput({ name: "Worldline", shortCode: "WOR" }), ME);
    await createBillable(db, billInput({ name: "Worldline" }), ME);
    expect(await resolveEndCustomerId(db, "worldline")).not.toBeNull();
    expect(await resolveBillableId(db, "WORLDLINE")).not.toBeNull();
    expect(await code(createEndCustomer(db, endInput({ name: "WORLDLINE" }), ME))).toBe("NAME_EXISTS");
    expect(await code(createBillable(db, billInput({ name: "worldline" }), ME))).toBe("NAME_EXISTS");
  });

  it("refuse un nom vide, un nom accentué déjà pris et une TVA illisible", async () => {
    await createEndCustomer(db, endInput({ name: "Acme" }), ME);
    expect(await code(createEndCustomer(db, endInput({ name: "  " }), ME))).toBe("NAME_REQUIRED");
    expect(await code(createEndCustomer(db, endInput({ name: "ACMÉ" }), ME))).toBe("NAME_EXISTS");
    expect(await code(createBillable(db, billInput({ name: "Autre", vatRate: "abc" }), ME))).toBe(
      "VAT_INVALID",
    );
  });

  it("renommer garde l'ancien nom comme alias résolvable (dans chaque rôle)", async () => {
    const end = await createEndCustomer(db, endInput({ name: "Acme" }), ME);
    await updateEndCustomer(db, end, endInput({ name: "Acme Corp" }), ME);
    expect(await resolveEndCustomerId(db, "Acme")).toBe(end);
    const bill = await createBillable(db, billInput({ name: "Beta" }), ME);
    await updateBillable(db, bill, billInput({ name: "Beta Holding" }), ME);
    expect(await resolveBillableId(db, "beta")).toBe(bill);
    expect((await loadRows(db)).ends[0].aliases.map((a) => a.alias)).toEqual(["Acme"]);
  });

  it("détecte une modification concurrente", async () => {
    const id = await createBillable(db, billInput(), ME);
    const [b] = (await loadRows(db)).billables;
    await updateBillable(db, id, billInput({ notes: "a" }), ME, b.updatedAt);
    expect(await code(updateBillable(db, id, billInput({ notes: "b" }), ME, b.updatedAt))).toBe("STALE");
  });

  it("alias : un nom ne désigne qu'un client dans un rôle, mais peut exister dans l'autre", async () => {
    const a = await createEndCustomer(db, endInput({ name: "A" }), ME);
    const b = await createEndCustomer(db, endInput({ name: "B" }), ME);
    const bill = await createBillable(db, billInput({ name: "Facturé" }), ME);
    await addAlias(db, "end", a, "Alpha", "manual", ME);
    expect(await code(addAlias(db, "end", b, "alpha", "manual", ME))).toBe("ALIAS_EXISTS");
    await addAlias(db, "billable", bill, "Alpha", "pennylane", ME);
    const alias = (await loadRows(db)).ends.find((e) => e.id === a)?.aliases[0];
    await removeAlias(db, "end", alias?.id ?? "", ME);
    expect(await resolveEndCustomerId(db, "Alpha")).toBeNull();
    expect(await resolveBillableId(db, "Alpha")).toBe(bill);
  });

  it("supprimer un client final supprime ses lignes ; supprimer un client facturé détache ses clients et lignes", async () => {
    const bill = await createBillable(db, billInput(), ME);
    const end = await createEndCustomer(db, endInput({ billableCustomerId: bill }), ME);
    const line = await createLine(db, { ...identity(end), billableCustomerId: bill }, ME);
    await deleteBillable(db, bill, ME);
    let rows = await loadRows(db);
    expect(rows.billables).toEqual([]);
    expect(rows.ends[0].billableId).toBeNull();
    expect(rows.lines.find((l) => l.id === line)?.billableId).toBeNull();
    await deleteEndCustomer(db, end, ME);
    rows = await loadRows(db);
    expect(rows.ends).toEqual([]);
    expect(rows.lines).toEqual([]);
  });

  it("fusionne deux clients finaux : alias, lignes et champs vides repris", async () => {
    const keep = await createEndCustomer(db, endInput({ name: "Acme", shortCode: null }), ME);
    const drop = await createEndCustomer(
      db,
      endInput({ name: "Acme SAS", shortCode: "ACM", groupName: "Groupe A" }),
      ME,
    );
    await addAlias(db, "end", drop, "ACME FR", "manual", ME);
    await createLine(db, identity(drop), ME);
    expect(await code(mergeEndCustomers(db, keep, keep, ME))).toBe("MERGE_SELF");
    await mergeEndCustomers(db, drop, keep, ME);
    const rows = await loadRows(db);
    expect(rows.ends).toHaveLength(1);
    expect(rows.ends[0]).toMatchObject({ id: keep, shortCode: "ACM", groupName: "Groupe A" });
    expect(rows.ends[0].aliases.map((a) => a.alias).sort()).toEqual(["ACME FR", "Acme SAS"]);
    expect(rows.lines[0].endId).toBe(keep);
    expect(await resolveEndCustomerId(db, "acme sas")).toBe(keep);
  });

  it("fusionne deux clients facturés : clients finaux et lignes suivent, Pennylane et TVA repris", async () => {
    const keep = await createBillable(db, billInput({ name: "RTTB", vatRate: null }), ME);
    const drop = await createBillable(
      db,
      billInput({ name: "REGIE DES TRANSPORTS", pennylaneCustomerId: "147816002", paymentDelayDays: 60 }),
      ME,
    );
    const end = await createEndCustomer(db, endInput({ name: "RTTB", billableCustomerId: drop }), ME);
    await createLine(db, { ...identity(end), billableCustomerId: drop }, ME);
    await mergeBillables(db, drop, keep, ME);
    const rows = await loadRows(db);
    expect(rows.billables).toHaveLength(1);
    expect(rows.billables[0]).toMatchObject({
      id: keep,
      pennylaneId: "147816002",
      delay: 60,
      vatRate: "0.2",
    });
    expect(rows.ends[0].billableId).toBe(keep);
    expect(rows.lines[0].billableId).toBe(keep);
    expect(await resolveBillableId(db, "regie des transports")).toBe(keep);
  });
});

describe("lignes de facturation : édition en place", () => {
  let db: Db;
  let endId: string;
  let billId: string;
  beforeEach(async () => {
    db = await createTestDb();
    billId = await createBillable(db, billInput({ paymentDelayDays: 60 }), ME);
    endId = await createEndCustomer(db, endInput({ billableCustomerId: billId }), ME);
  });

  it("une ligne est unique par type, code long et produit, tous clients confondus", async () => {
    const other = await createEndCustomer(db, endInput({ name: "Autre", shortCode: null }), ME);
    await createLine(db, identity(endId), ME);
    expect(await code(createLine(db, identity(endId), ME))).toBe("LINE_EXISTS");
    expect(await code(createLine(db, identity(other, { longCode: "suidf-fr-xxx" }), ME))).toBe("LINE_EXISTS");
    expect(await code(createLine(db, identity(endId, { longCode: " " }), ME))).toBe("CODE_REQUIRED");
    await createLine(db, identity(endId, { kind: "ps", longCode: "PSIDF-FR-XXX", product: "" }), ME);
    expect((await loadRows(db)).lines).toHaveLength(2);
    // Le code projet de base se déduit du code de facture.
    expect((await loadRows(db)).lines.find((l) => l.kind === "mrr")?.projectCode).toBe("IDF-FR-XXX");
  });

  it("modifie la périodicité et la première facturation en place, avec valeurs effectives recalculées", async () => {
    const id = await createLine(db, identity(endId), ME);
    expect((await loadLineRows(db, [id]))[0].gaps).toEqual(["frequency", "firstBilling"]);
    await patchLines(db, [id], { frequency: "Annual", firstBillingDate: "2026-12-01" }, ME);
    const [row] = await loadLineRows(db, [id]);
    expect(row).toMatchObject({
      frequency: "Annual",
      firstBillingDate: "2026-12-01",
      firstBillingSource: "manual",
      effectiveVatRate: "0.2",
      effectiveDelayDays: 60,
      effectiveBillableName: "Worldline",
      gaps: [],
    });
    // Effacer la date efface aussi son origine.
    await patchLines(db, [id], { firstBillingDate: null }, ME);
    expect((await loadLineRows(db, [id]))[0]).toMatchObject({
      firstBillingDate: null,
      firstBillingSource: null,
    });
  });

  it("une TVA et un client facturé propres à la ligne surchargent ceux du client final ; null les rétablit", async () => {
    const other = await createBillable(db, billInput({ name: "Autre", vatRate: "0" }), ME);
    const id = await createLine(db, identity(endId), ME);
    await patchLines(db, [id], { billableCustomerId: other, vatRate: "5,5 %", paymentDelayDays: 30 }, ME);
    expect((await loadLineRows(db, [id]))[0]).toMatchObject({
      billableCustomerId: other,
      effectiveBillableName: "Autre",
      vatRate: "0.055",
      effectiveVatRate: "0.055",
      effectiveDelayDays: 30,
    });
    await patchLines(db, [id], { billableCustomerId: null, vatRate: null, paymentDelayDays: null }, ME);
    expect((await loadLineRows(db, [id]))[0]).toMatchObject({
      billableCustomerId: null,
      effectiveBillableName: "Worldline",
      vatRate: null,
      effectiveVatRate: "0.2",
    });
    expect(await code(patchLines(db, [id], { vatRate: "abc" }, ME))).toBe("VAT_INVALID");
  });

  it("modifie plusieurs lignes d'un coup", async () => {
    const a = await createLine(db, identity(endId), ME);
    const b = await createLine(db, identity(endId, { longCode: "SUIDF-FR-YYY" }), ME);
    expect(await patchLines(db, [a, b], { frequency: "Monthly", status: "ended" }, ME)).toBe(2);
    const rows = await loadLineRows(db, [a, b]);
    expect(rows.every((r) => r.frequency === "Monthly" && r.status === "ended")).toBe(true);
    expect((await loadHistory(db)).some((h) => h.action === "line.bulk")).toBe(true);
  });

  it("déplace une ligne vers un autre client final et la supprime", async () => {
    const other = await createEndCustomer(db, endInput({ name: "Autre", shortCode: null }), ME);
    const id = await createLine(db, identity(endId), ME);
    await updateLineIdentity(db, id, identity(other, { product: "Support", projectName: "P" }), ME);
    expect((await loadLineRows(db, [id]))[0]).toMatchObject({
      endCustomerName: "Autre",
      product: "Support",
      projectName: "P",
    });
    await deleteLine(db, id, ME);
    expect(await loadLineRows(db, [id])).toEqual([]);
  });
});

// ------------------------------------------------------------------------------ construction

const fact = (over: Partial<FactRevenueLine>): FactRevenueLine => ({
  invoiceId: "F1",
  invoiceLineId: "1",
  endCustomer: "IDFm",
  billableCustomer: "Worldline",
  shortCode: null,
  longCode: "SUIDF-FR-XXX",
  project: "NA",
  revenueCategory: "Licensing",
  revenueSubCategory: "Licence",
  vatRate: "0.2",
  invoiceDate: "2026-10-20",
  accrualDate: null,
  periodStartDate: "2026-10-01",
  periodEndDate: "2026-12-31",
  dueDate: null,
  datePaid: null,
  paymentTerms: null,
  paymentStatus: null,
  baseAmountExVat: "300",
  amountVat: null,
  amountIncVat: null,
  currency: "EUR",
  dealStatus: null,
  salesStatus: null,
  scenario: null,
  source: "Pennylane",
  period: null,
  transType: "Invoice",
  ...over,
});
const facts = [
  fact({}),
  fact({ invoiceId: "F5", endCustomer: "WORLDLINE FRANCE SAS" }),
  fact({
    invoiceId: "F6",
    endCustomer: "WORLDLINE FRANCE SAS",
    longCode: "PSIDF-FR-XXX",
    revenueCategory: "Professional Services",
    revenueSubCategory: "Intégration",
  }),
  fact({
    invoiceId: "F7",
    endCustomer: "Worldline",
    longCode: "SUWOR-FR-BMP",
    revenueSubCategory: "Bill match pay",
  }),
];
const dimension: DimensionData = {
  endCustomers: [
    {
      name: "IDFm",
      shortCode: "IDF",
      groupName: "IDFm",
      country: "FR",
      active: true,
      mainBillable: "Worldline",
      otherNames: ["Worldline France Sas"],
    },
    {
      name: "Worldline",
      shortCode: "WOR",
      groupName: "Worldline",
      country: "FR",
      active: true,
      mainBillable: "Worldline",
      otherNames: [],
    },
  ],
  projects: [
    {
      endCustomer: "IDFm",
      baseCode: "IDF-FR-XXX",
      suCode: "SUIDF-FR-XXX",
      psCode: "PSIDF-FR-XXX",
      name: "NA",
      shortCode: "IDF",
      start: null,
      end: null,
      active: true,
      prospect: false,
      mainBillable: "Worldline",
    },
    {
      endCustomer: "Worldline",
      baseCode: "WOR-FR-BMP",
      suCode: "SUWOR-FR-BMP",
      psCode: "PSWOR-FR-BMP",
      name: "Bill, match & pay",
      shortCode: "WOR",
      start: null,
      end: null,
      active: true,
      prospect: false,
      mainBillable: "Worldline",
    },
  ],
  billables: [
    {
      name: "Worldline",
      legalName: "WORLDLINE FRANCE SAS",
      pennylaneId: "111936319",
      city: "Bezons",
      country: "FR",
    },
  ],
  pennylane: [
    { id: "111936319", name: "WORLDLINE FRANCE SAS", paymentDays: 60, city: "Bezons", country: "FR" },
  ],
};
const seedOf = (): ReferentialSeed => buildReferentialSeed({ today: "2026-11-03", facts, dimension }).seed;

describe("écriture de la construction", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("écrit clients finaux, client facturé, alias et lignes (IDFm et Worldline)", async () => {
    const stats = await applySeed(db, seedOf(), ME);
    expect(stats).toMatchObject({ endCreated: 2, billableCreated: 1, linesCreated: 3 });
    const rows = await loadRows(db);
    expect(rows.ends.map((e) => [e.name, e.shortCode]).sort()).toEqual([
      ["IDFm", "IDF"],
      ["Worldline", "WOR"],
    ]);
    expect(rows.billables[0]).toMatchObject({
      name: "Worldline",
      pennylaneId: "111936319",
      delay: 60,
      vatRate: "0.2",
    });
    const worldline = rows.billables[0];
    expect(rows.ends.every((e) => e.billableId === worldline.id)).toBe(true);
    const idf = rows.ends.find((e) => e.name === "IDFm");
    expect(
      rows.lines
        .filter((l) => l.endId === idf?.id)
        .map((l) => l.longCode)
        .sort(),
    ).toEqual(["PSIDF-FR-XXX", "SUIDF-FR-XXX"]);
    expect(idf?.aliases.map((a) => a.alias.toLowerCase())).toContain("worldline france sas");
    expect(await resolveEndCustomerId(db, "WORLDLINE FRANCE SAS")).toBe(idf?.id);
    expect(await resolveBillableId(db, "WORLDLINE FRANCE SAS")).toBe(worldline.id);
  });

  it("est idempotent et n'écrase jamais une valeur saisie", async () => {
    await applySeed(db, seedOf(), ME);
    const line = (await loadRows(db)).lines.find((l) => l.longCode === "SUIDF-FR-XXX");
    await patchLines(db, [line?.id ?? ""], { frequency: "Annual", firstBillingDate: "2030-01-01" }, ME);
    const again = await applySeed(db, seedOf(), ME);
    expect(again).toMatchObject({ endCreated: 0, billableCreated: 0, linesCreated: 0, linesUpdated: 0 });
    const kept = (await loadRows(db)).lines.find((l) => l.id === line?.id);
    expect(kept).toMatchObject({
      frequency: "Annual",
      firstBillingDate: "2030-01-01",
      firstBillingSource: "manual",
    });
  });

  it("normalise la TVA reçue (« 20 % », « 5,5 ») et refuse une valeur illisible, sans rien écrire", async () => {
    const seed = seedOf();
    seed.billables[0] = { ...seed.billables[0], vatRate: "20 %" };
    seed.lines = seed.lines.map((l) => (l.kind === "ps" ? { ...l, vatRate: "5,5" } : l));
    await applySeed(db, seed, ME);
    const rows = await loadRows(db);
    expect(rows.billables[0].vatRate).toBe("0.2");
    expect(rows.lines.find((l) => l.kind === "ps")?.vatRate).toBe("0.055");

    const other = createTestDb();
    const bad = seedOf();
    bad.billables[0] = { ...bad.billables[0], vatRate: "vingt" };
    await expect(applySeed(await other, bad, ME)).rejects.toMatchObject({ code: "VAT_INVALID" });
    expect((await loadRows(await other)).billables).toEqual([]);
  });

  it("avec `overwrite`, un classeur identique à la base ne modifie rien (TVA comparée comme un taux)", async () => {
    await applySeed(db, seedOf(), ME);
    const stats = await applySeed(db, seedOf(), ME, { overwrite: true });
    expect(stats).toMatchObject({ billableUpdated: 0, endUpdated: 0, linesUpdated: 0, aliasesAdded: 0 });
  });

  it("ne crée rien en aperçu", async () => {
    const stats = await applySeed(db, seedOf(), ME, { dryRun: true });
    expect(stats.linesCreated).toBe(3);
    const rows = await loadRows(db);
    expect([rows.ends.length, rows.billables.length, rows.lines.length]).toEqual([0, 0, 0]);
  });

  it("avec `overwrite`, l'import remplace les valeurs existantes", async () => {
    await applySeed(db, seedOf(), ME);
    const seed = seedOf();
    seed.billables[0] = { ...seed.billables[0], vatRate: "0", paymentDelayDays: 30 };
    seed.lines = seed.lines.map((l) => ({ ...l, frequency: l.kind === "mrr" ? "Monthly" : null }));
    await applySeed(db, seed, ME, { overwrite: true });
    const rows = await loadRows(db);
    expect(rows.billables[0]).toMatchObject({ vatRate: "0", delay: 30 });
    expect(rows.lines.filter((l) => l.kind === "mrr").every((l) => l.frequency === "Monthly")).toBe(true);
  });

  it("une ligne sans produit adopte le produit des factures, sans doublon", async () => {
    const bare = seedOf();
    bare.lines = bare.lines.map((l) => ({
      ...l,
      product: "",
      frequency: null,
      firstBillingDate: null,
      firstBillingSource: null,
    }));
    await applySeed(db, { ...bare, billables: [], endCustomers: bare.endCustomers }, ME);
    await applySeed(db, seedOf(), ME);
    const rows = await loadRows(db);
    expect(rows.lines).toHaveLength(3);
    expect(rows.lines.find((l) => l.longCode === "SUIDF-FR-XXX")).toMatchObject({
      product: "Licence",
      frequency: "Quarterly",
    });
  });

  it("signale un alias déjà attribué et une ligne dont le code appartient à un autre client", async () => {
    await applySeed(db, seedOf(), ME);
    const clash: ReferentialSeed = {
      endCustomers: [{ name: "Intrus", aliases: [{ alias: "IDFm", source: "mrr" }] }],
      billables: [],
      lines: [
        { endCustomer: "Intrus", billable: null, kind: "mrr", longCode: "SUIDF-FR-XXX", product: "Licence" },
      ],
    };
    const stats = await applySeed(db, clash, ME);
    expect(stats.conflicts).toEqual(expect.arrayContaining(["IDFm", "SUIDF-FR-XXX"]));
    expect(await resolveEndCustomerId(db, "IDFm")).not.toBe(await resolveEndCustomerId(db, "Intrus"));
  });

  it("traite plusieurs milliers de lignes en une transaction", async () => {
    const seed: ReferentialSeed = { endCustomers: [], billables: [], lines: [] };
    for (let i = 0; i < 1200; i++) {
      seed.billables.push({ name: `Facturé ${i % 40}`, aliases: [] });
      seed.endCustomers.push({ name: `Client ${i}`, billable: `Facturé ${i % 40}`, aliases: [] });
      seed.lines.push({
        endCustomer: `Client ${i}`,
        billable: null,
        kind: "mrr",
        longCode: `SUC${i}-FR-XXX`,
        product: "Licence",
        frequency: "Monthly",
      });
    }
    const stats = await applySeed(db, seed, ME);
    expect(stats).toMatchObject({ endCreated: 1200, billableCreated: 40, linesCreated: 1200 });
    expect((await loadRows(db)).lines).toHaveLength(1200);
  }, 60_000);
});

describe("Base de facturation", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("« Points à compléter » écrit dans la base ; le moteur relit la saisie par code, même avec un nom inconnu", async () => {
    await saveBillingCompletion(db, {
      projectCode: "SUNEW-FR-API",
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
    const rows = await loadRows(db);
    expect(rows.ends[0]).toMatchObject({ name: "Nouveau client", status: "prospect" });
    expect(rows.billables[0]).toMatchObject({ name: "Nouveau Holding", vatRate: "0.2", delay: 45 });
    expect(rows.ends[0].billableId).toBe(rows.billables[0].id);
    expect(rows.lines[0]).toMatchObject({
      kind: "mrr",
      longCode: "SUNEW-FR-API",
      product: "Licence",
      frequency: "Quarterly",
      firstBillingDate: "2026-12-01",
      firstBillingSource: "manual",
    });
    expect((await loadHistory(db)).map((h) => h.action)).toContain("completion.save");

    const manual = await loadReferentialCompletions(db);
    const input = { kind: "licensing" as const, projectCode: "SUNEW-FR-API", subCategory: "Licence" };
    const byName = resolveLineProfile({ ...input, customer: "Nouveau client" }, EMPTY_REFERENCE, manual);
    expect(byName.fields.vatRate).toEqual({ value: "0.2", source: "manual" });
    expect(byName.fields.billableCustomer).toEqual({ value: "Nouveau Holding", source: "manual" });
    expect(byName.manual).toMatchObject({
      billingMode: "Quarterly",
      anchorDate: "2026-12-01",
      paymentDelayDays: 45,
    });
    // Le code seul suffit : l'orthographe du client dans la ligne MRR peut être inconnue.
    const byCode = resolveLineProfile({ ...input, customer: "NOUVEAU CLIENT SARL" }, EMPTY_REFERENCE, manual);
    expect(byCode.fields.vatRate).toEqual({ value: "0.2", source: "manual" });
    expect(byCode.manual?.billingMode).toBe("Quarterly");
  });

  it("une TVA différente de celle du client facturé devient celle de la ligne ; un autre client facturé aussi", async () => {
    await saveBillingCompletion(db, {
      projectCode: "SUACM-FR-A",
      customer: "Acme",
      actor: ME,
      values: { billableCustomer: "Acme Holding", vatRate: "0.2" },
    });
    await saveBillingCompletion(db, {
      projectCode: "SUACM-FR-B",
      customer: "Acme",
      actor: ME,
      values: { vatRate: "0" },
    });
    await saveBillingCompletion(db, {
      projectCode: "SUACM-FR-C",
      customer: "ACME",
      actor: ME,
      values: { billableCustomer: "Autre Facturé", vatRate: "0.055" },
    });
    const rows = await loadRows(db);
    const holding = rows.billables.find((b) => b.name === "Acme Holding");
    expect(holding?.vatRate).toBe("0.2");
    const lineB = rows.lines.find((l) => l.longCode === "SUACM-FR-B");
    expect(lineB?.vatRate).toBe("0");
    const lineC = rows.lines.find((l) => l.longCode === "SUACM-FR-C");
    expect(lineC?.billableId).toBe(rows.billables.find((b) => b.name === "Autre Facturé")?.id);
    expect(rows.ends).toHaveLength(1);
    const manual = await loadReferentialCompletions(db);
    const profile = (c: string) =>
      resolveLineProfile(
        { kind: "licensing", customer: "Acme", projectCode: c, subCategory: null },
        EMPTY_REFERENCE,
        manual,
      );
    expect(profile("SUACM-FR-A").fields.vatRate.value).toBe("0.2");
    expect(profile("SUACM-FR-B").fields.vatRate.value).toBe("0");
    expect(profile("SUACM-FR-C").fields.billableCustomer.value).toBe("Autre Facturé");
  });

  it("une saisie égale à la valeur du client facturé lève la surcharge de la ligne (TVA, délai, client facturé)", async () => {
    const a = { projectCode: "SUACM-FR-A", customer: "Acme", actor: ME };
    await saveBillingCompletion(db, {
      ...a,
      values: { billableCustomer: "Acme Holding", vatRate: "0.2", paymentDelayDays: 30 },
    });
    await saveBillingCompletion(db, { ...a, values: { vatRate: "0", paymentDelayDays: 60 } });
    let line = (await loadRows(db)).lines[0];
    expect([line.vatRate, line.delay]).toEqual(["0", 60]);
    // Retour aux valeurs du client facturé : plus de surcharge, la TVA et le délai effectifs sont les siens.
    await saveBillingCompletion(db, { ...a, values: { vatRate: "0.2", paymentDelayDays: 30 } });
    line = (await loadRows(db)).lines[0];
    expect([line.vatRate, line.delay]).toEqual([null, null]);

    const b = { projectCode: "SUACM-FR-B", customer: "Acme", actor: ME };
    await saveBillingCompletion(db, { ...b, values: { billableCustomer: "Autre Facturé" } });
    const rows = await loadRows(db);
    const lineB = rows.lines.find((l) => l.longCode === "SUACM-FR-B");
    expect(lineB?.billableId).toBe(rows.billables.find((x) => x.name === "Autre Facturé")?.id);
    await saveBillingCompletion(db, { ...b, values: { billableCustomer: "Acme Holding" } });
    expect((await loadRows(db)).lines.find((l) => l.longCode === "SUACM-FR-B")?.billableId).toBeNull();
  });

  it("fournit la TVA du cut-off et le catalogue de création de lignes MRR", async () => {
    await applySeed(db, seedOf(), ME);
    const vat = await loadReferentialVat(db);
    expect(vat).toEqual(
      expect.arrayContaining([
        { name: "IDFm", rate: "0.2" },
        { name: "WORLDLINE FRANCE SAS", rate: "0.2" },
      ]),
    );
    const catalog = await loadReferentialCatalog(db);
    expect(catalog.clients.sort()).toEqual(["IDFm", "Worldline"]);
    expect(catalog.items.map((i) => i.projectCode).sort()).toEqual(["SUIDF-FR-XXX", "SUWOR-FR-BMP"]);
    const index = await loadEndNameIndex(db);
    expect(index.has("worldline france sas")).toBe(true);
  });
});

describe("sources de la construction (Neon)", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });

  it("lit les compléments de facturation", async () => {
    await db.insert(billingCompletion).values({
      key: "suacm fr xxx|acme",
      projectCode: "SUACM-FR-XXX",
      customer: "Acme",
      values: { vatRate: "0.2" },
      updatedBy: ME,
    });
    expect(await readCompletionRows(db)).toEqual([
      { customer: "Acme", projectCode: "SUACM-FR-XXX", values: { vatRate: "0.2" } },
    ]);
  });

  it("lit les lignes MRR et PS des versions, sans doublon", async () => {
    const [m] = await db.insert(mrr).values({ closingMonth: "2026-09", createdBy: ME }).returning();
    const [v] = await db
      .insert(mrrVersion)
      .values({
        mrrId: m.id,
        number: 1,
        status: "DRAFT",
        origin: "manual",
        horizonStart: "2026-01",
        horizonEnd: "2026-12",
        actualsSource: "none",
        createdBy: ME,
        updatedBy: ME,
      })
      .returning();
    const [sc] = await db
      .insert(mrrScenario)
      .values({ versionId: v.id, code: "BC", label: "BC", position: 0 })
      .returning();
    const base = {
      versionId: v.id,
      scenarioId: sc.id,
      client: "Acme",
      projectCode: "SUACM-FR-XXX",
      product: "Licence",
      position: 0,
    };
    await db.insert(mrrLine).values([
      { ...base, frequency: "Annual", vatPercent: "20", startDate: "2026-02-01", origin: "manual" },
      { ...base, scenarioId: sc.id, frequency: "Monthly", origin: "manual", position: 1 },
    ]);
    await db.insert(mrrPsRow).values({
      versionId: v.id,
      scenarioId: sc.id,
      client: "Acme",
      projectCode: "PSACM-FR-XXX",
      product: "Intégration",
      month: "2026-05",
      amount: "100.00",
      source: "import",
    });
    const rows = await readMrrRows(db);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.kind === "mrr")).toMatchObject({
      client: "Acme",
      frequency: "Annual",
      vatPercent: "20.00",
      startDate: "2026-02-01",
      origin: "manual",
    });
    expect(rows.find((r) => r.kind === "ps")).toMatchObject({
      projectCode: "PSACM-FR-XXX",
      frequency: null,
      origin: "import",
    });
  });

  it("première version absente : source vide ; toute autre erreur de lecture remonte", async () => {
    await db.execute(sql`drop table customer_billing_line, customer_alias, customer cascade`);
    expect(await readLegacy(db)).toEqual({ data: { customers: [], lines: [] }, edited: 0 });
    // Erreur enveloppée (Drizzle place l'erreur du pilote dans `cause`) : relation inexistante tolérée.
    const missing = {
      select: () => {
        throw new Error("échec", { cause: { code: "42P01" } });
      },
    } as unknown as Db;
    expect((await readLegacy(missing)).edited).toBe(0);
    // Connexion perdue, délai dépassé… : jamais confondu avec une source vide.
    const broken = {
      select: () => {
        throw new Error("connexion perdue");
      },
    } as unknown as Db;
    await expect(readLegacy(broken)).rejects.toThrow("connexion perdue");
  });

  it("de la première version : seules les fiches et lignes modifiées à la main (journal d'audit) sont marquées", async () => {
    const [c1] = await db
      .insert(legacyCustomer)
      .values({ name: "Acme", nameKey: "acme", vatRate: "0.200000", createdBy: ME, updatedBy: ME })
      .returning();
    const [c2] = await db
      .insert(legacyCustomer)
      .values({ name: "Beta", nameKey: "beta", billableCustomerId: c1.id, createdBy: ME, updatedBy: ME })
      .returning();
    await db.insert(legacyCustomerAlias).values({
      customerId: c1.id,
      alias: "ACME SAS",
      aliasKey: "acme sas",
      source: "manual",
      createdBy: ME,
    });
    const lineValues = {
      kind: "mrr",
      product: "Licence",
      frequency: "Monthly",
      createdBy: ME,
      updatedBy: ME,
    };
    await db.insert(legacyCustomerBillingLine).values([
      { ...lineValues, customerId: c1.id, projectCode: "SUACM-FR-XXX", lineKey: "suacm fr xxx|licence" },
      { ...lineValues, customerId: c2.id, projectCode: "SUBET-FR-XXX", lineKey: "subet fr xxx|licence" },
      { ...lineValues, customerId: c2.id, projectCode: "SUBET-FR-YYY", lineKey: "subet fr yyy|licence" },
    ]);
    const lines = await db.select().from(legacyCustomerBillingLine);
    const edited = lines.find((l) => l.projectCode === "SUACM-FR-XXX");
    await db.insert(auditLog).values([
      { actor: ME, module: "clients", action: "customer.update", entity: "customer", entityId: c1.id },
      {
        actor: ME,
        module: "clients",
        action: "line.update",
        entity: "customer_billing_line",
        entityId: edited?.id,
      },
      {
        actor: ME,
        module: "clients",
        action: "completion.save",
        entity: "customer",
        entityId: c2.id,
        after: { projectCode: "SUBET-FR-XXX" },
      },
      // Les entrées de la nouvelle base (autres entités) ne comptent pas.
      { actor: ME, module: "clients", action: "line.update", entity: "billing_line", entityId: edited?.id },
    ]);
    const { data, edited: count } = await readLegacy(db);
    const byName = Object.fromEntries(data.customers.map((c) => [c.name, c]));
    expect(byName.Acme).toMatchObject({
      edited: true,
      vatRate: "0.2",
      lineCount: 1,
      aliases: [{ alias: "ACME SAS", source: "manual" }],
    });
    expect(byName.Beta).toMatchObject({ edited: true, billableName: "Acme" });
    const flags = Object.fromEntries(data.lines.map((l) => [l.projectCode, l.edited]));
    expect(flags).toEqual({ "SUACM-FR-XXX": true, "SUBET-FR-XXX": true, "SUBET-FR-YYY": false });
    expect(count).toBe(4);
  });
});
