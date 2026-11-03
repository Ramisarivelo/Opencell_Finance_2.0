import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { diffDays, type IsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import { buildInvoiceReference, codeSubKey } from "@/modules/billing/engine/reference/invoice-reference";
import type { ManualValues } from "@/modules/billing/engine/reference/manual";
import { baseCodeOf, codeKey, invoiceCodeOf, invoicePrefix, trigramOf } from "./codes";
import type { DimensionData } from "./dimension";
import { lineKeyOf } from "./keys";
import type { ReferentialSeed, SeedAlias, SeedBillable, SeedEnd, SeedLine } from "./seed";
import type {
  AliasSource,
  Anomaly,
  AnomalyCode,
  BillableStatus,
  BillingFrequency,
  EndCustomerStatus,
  LineKind,
  LineStatus,
  VatRegime,
} from "./types";
import { parseVatRate } from "./vat";

/**
 * Construction de la base clients : « base saine » issue du Fact_Revenue ACTUEL, enrichie par le classeur de
 * référentiel, les lignes des versions MRR, les compléments de facturation et la première version de la base.
 * Calcul pur : le résultat (`ReferentialSeed`) est écrit par le dépôt, sans jamais écraser une valeur saisie.
 *
 * Principes :
 * - Le CODE désigne le client final, pas son nom : dans Fact_Revenue, le client final est parfois un client
 *   facturé saisi à tort (« WORLDLINE FRANCE SAS » sur les codes de IDFm). Propriétaire d'un code : classeur
 *   (code exact), sinon trigramme unique, sinon client final le plus fréquent dans les factures. Les noms
 *   écartés deviennent des alias du client final.
 * - Client final et client facturé sont deux fiches distinctes, reliées par la ligne de facturation.
 * - Chaque valeur est proposée avec un rang ; le meilleur rang l'emporte (voir `ATTR` et `LINK`).
 */

// ------------------------------------------------------------------------------ entrées

export type MrrRow = {
  client: string;
  projectCode: string | null;
  projectName: string | null;
  product: string | null;
  frequency: string | null;
  vatPercent: string | null;
  startDate: string | null;
  kind: LineKind;
  /** fact_revenue | import | manual : une ligne issue des factures n'apporte rien de plus qu'elles. */
  origin: string | null;
};

export type CompletionRow = { customer: string; projectCode: string | null; values: ManualValues };

export type LegacyCustomerRow = {
  name: string;
  /** Modifiée à la main (journal d'audit) : seules ces fiches font foi. */
  edited: boolean;
  status: string;
  billableName: string | null;
  country: string | null;
  shortCode: string | null;
  groupName: string | null;
  vatRate: string | null;
  vatRegime: string | null;
  paymentDelayDays: number | null;
  pennylaneCustomerId: string | null;
  notes: string | null;
  aliases: SeedAlias[];
  lineCount: number;
};

export type LegacyLineRow = {
  customerName: string;
  edited: boolean;
  kind: LineKind;
  projectCode: string;
  projectName: string | null;
  product: string;
  frequency: string | null;
  vatRate: string | null;
  firstBillingDate: string | null;
  paymentDelayDays: number | null;
  revenueCategory: string | null;
  dealStatus: string | null;
  status: string;
};

export type LegacyData = { customers: LegacyCustomerRow[]; lines: LegacyLineRow[] };

export type BuildInputs = {
  today: IsoDate;
  facts?: FactRevenueLine[] | null;
  dimension?: DimensionData | null;
  mrr?: MrrRow[] | null;
  completions?: CompletionRow[] | null;
  legacy?: LegacyData | null;
};

export type BuildResult = { seed: ReferentialSeed; anomalies: Anomaly[] };

// ------------------------------------------------------------------------------ rangs

/** Données descriptives (groupe, pays, TVA, délai…) : le plus saisi, puis le classeur, puis les factures. */
const ATTR = { completion: 1, edited: 2, mrr: 3, excel: 4, fact: 5, seeded: 6 } as const;
/** Liens (client facturé d'un client final ou d'une ligne) : les factures actuelles priment sur le classeur. */
const LINK = { completion: 1, edited: 2, fact: 3, mrr: 4, excel: 5, seeded: 6 } as const;
/** Orthographe du nom : classeur, puis factures, puis les autres sources. */
const NAME = { excel: 1, fact: 2, other: 3 } as const;

/** Une ligne est « en cours » si elle a été facturée dans les 13 derniers mois. */
const RECENT_DAYS = 400;

class Pick<T> {
  value: T | null = null;
  rank = Number.POSITIVE_INFINITY;
  offer(value: T | null | undefined, rank: number): void {
    if (value === null || value === undefined) return;
    if (typeof value === "string" && value.trim() === "") return;
    if (rank < this.rank) {
      this.value = value;
      this.rank = rank;
    }
  }
}

class EndNode {
  readonly name = new Pick<string>();
  readonly shortCode = new Pick<string>();
  readonly groupName = new Pick<string>();
  readonly country = new Pick<string>();
  readonly notes = new Pick<string>();
  /** Clé du client facturé principal. */
  readonly billable = new Pick<string>();
  readonly excelStatus = new Pick<EndCustomerStatus>();
  readonly explicitStatus = new Pick<EndCustomerStatus>();
  readonly aliases = new Map<string, SeedAlias>();
  readonly billCounts = new Map<string, number>();
  readonly trigramCounts = new Map<string, number>();
  factLines = 0;
  lastInvoice: IsoDate | null = null;
  /** Client connu seulement comme prospect (classeur) ou d'une version MRR / d'un complément. */
  prospectOnly = false;
  constructor(readonly key: string) {}
  get label(): string {
    return this.name.value ?? this.key;
  }
}

class BillNode {
  readonly name = new Pick<string>();
  readonly legalName = new Pick<string>();
  readonly pennylaneId = new Pick<string>();
  readonly country = new Pick<string>();
  readonly city = new Pick<string>();
  readonly vat = new Pick<string>();
  readonly regime = new Pick<VatRegime>();
  readonly delay = new Pick<number>();
  readonly status = new Pick<BillableStatus>();
  readonly notes = new Pick<string>();
  readonly aliases = new Map<string, SeedAlias>();
  /** TVA de la facture la plus récente adressée à ce client facturé. */
  factVat: { date: string; rate: string } | null = null;
  used = false;
  constructor(readonly key: string) {}
  get label(): string {
    return this.name.value ?? this.key;
  }
}

class LineNode {
  readonly projectCode = new Pick<string>();
  readonly projectName = new Pick<string>();
  readonly billable = new Pick<string>();
  readonly frequency = new Pick<BillingFrequency>();
  readonly first = new Pick<{ date: IsoDate; fromFact: boolean }>();
  readonly vat = new Pick<string>();
  readonly delay = new Pick<number>();
  readonly category = new Pick<string>();
  readonly deal = new Pick<string>();
  readonly notes = new Pick<string>();
  readonly explicitStatus = new Pick<LineStatus>();
  lastInvoice: IsoDate | null = null;
  hasInvoices = false;
  excelEnded = false;
  factVat: { date: string; rate: string } | null = null;
  constructor(
    readonly endKey: string,
    readonly kind: LineKind,
    readonly longCode: string,
    public product: string,
    public lineKey: string,
  ) {}
}

// ------------------------------------------------------------------------------ utilitaires

const FREQUENCIES = new Set<string>(["Monthly", "Quarterly", "Semi-annual", "Annual"]);
const asFrequency = (value: string | null | undefined): BillingFrequency | null =>
  value && FREQUENCIES.has(value) ? (value as BillingFrequency) : null;
const isServices = (category: string | null | undefined) => norm(category).includes("service");
const isAccrual = (line: FactRevenueLine) => norm(line.transType).includes("accrual");
const text = (value: string | null | undefined): string | null => {
  const out = value?.trim();
  return out ? out : null;
};
const maxDate = (a: string | null, b: string | null | undefined): string | null =>
  b && (!a || b > a) ? b : a;

function mostCommon(counts: Map<string, number>): string | null {
  let best: string | null = null;
  let n = 0;
  for (const [key, count] of counts)
    if (count > n) {
      best = key;
      n = count;
    }
  return best;
}

type Seen = { text: string; n: number; last: string };
function bump(map: Map<string, Seen>, value: string | null, date: string): void {
  const label = text(value);
  if (!label) return;
  const key = norm(label);
  const seen = map.get(key);
  if (seen) {
    seen.n++;
    if (date > seen.last) seen.last = date;
  } else map.set(key, { text: label, n: 1, last: date });
}
function modal(map: Map<string, Seen>): Seen | null {
  let best: Seen | null = null;
  for (const seen of map.values())
    if (!best || seen.n > best.n || (seen.n === best.n && seen.last > best.last)) best = seen;
  return best;
}

const ratio = (value: string | null | undefined) => (value ? parseVatRate(value) : null);

// ------------------------------------------------------------------------------ construction

export function buildReferentialSeed(inputs: BuildInputs): BuildResult {
  const { today } = inputs;
  const ends = new Map<string, EndNode>();
  const endAlias = new Map<string, EndNode>();
  const bills = new Map<string, BillNode>();
  const billAlias = new Map<string, BillNode>();
  const billByPennylane = new Map<string, BillNode>();
  const ownerByCode = new Map<string, EndNode>();
  const trigrams = new Map<string, Set<EndNode>>();
  const lines = new Map<string, LineNode>();
  const linesByCode = new Map<string, LineNode[]>();
  const notes = new Map<AnomalyCode, { count: number; examples: string[] }>();
  const factVatByLine = new Map<LineNode, { date: string; rate: string }>();

  const note = (code: AnomalyCode, example: string) => {
    const entry = notes.get(code) ?? { count: 0, examples: [] };
    entry.count++;
    if (entry.examples.length < 12) entry.examples.push(example);
    notes.set(code, entry);
  };

  // -- clients finaux
  const findEnd = (name: string | null | undefined): EndNode | null => {
    const key = norm(name);
    return key ? (ends.get(key) ?? endAlias.get(key) ?? null) : null;
  };
  const ensureEnd = (name: string, rank: number): EndNode => {
    const label = name.trim();
    let node = findEnd(label);
    if (!node) {
      node = new EndNode(norm(label));
      ends.set(node.key, node);
    }
    node.name.offer(label, rank);
    return node;
  };
  const addEndAlias = (node: EndNode, alias: string, source: AliasSource): boolean => {
    const key = norm(alias);
    if (!key || key === node.key) return true;
    const existing = findEnd(alias);
    if (existing) return existing === node;
    endAlias.set(key, node);
    node.aliases.set(key, { alias: alias.trim(), source });
    return true;
  };

  // -- clients facturés
  const findBill = (name: string | null | undefined): BillNode | null => {
    const key = norm(name);
    return key ? (bills.get(key) ?? billAlias.get(key) ?? null) : null;
  };
  const ensureBill = (name: string, rank: number): BillNode => {
    const label = name.trim();
    let node = findBill(label);
    if (!node) {
      node = new BillNode(norm(label));
      bills.set(node.key, node);
    }
    node.name.offer(label, rank);
    return node;
  };
  const addBillAlias = (node: BillNode, alias: string, source: AliasSource): void => {
    const key = norm(alias);
    if (!key || key === node.key) return;
    if (findBill(alias)) return;
    billAlias.set(key, node);
    node.aliases.set(key, { alias: alias.trim(), source });
  };

  // -- codes et lignes
  const registerCode = (owner: EndNode, code: string) => {
    const key = codeKey(code);
    if (key && !ownerByCode.has(key)) ownerByCode.set(key, owner);
  };
  /** Propriétaire d'un code, qu'il soit de facture (SUIDF-FR-XXX) ou de base (IDF-FR-XXX). */
  const ownerOfCode = (code: string): EndNode | null => {
    const base = baseCodeOf(code);
    for (const candidate of [code, base, invoiceCodeOf(base, "mrr"), invoiceCodeOf(base, "ps")]) {
      const owner = ownerByCode.get(codeKey(candidate));
      if (owner) return owner;
    }
    return null;
  };
  const indexLine = (node: LineNode) => {
    const slot = `${node.kind}|${codeKey(node.longCode)}`;
    linesByCode.set(slot, [...(linesByCode.get(slot) ?? []), node]);
  };
  /** Ligne d'un code (et d'un produit si précisé) pour ce type : exacte, sinon la première du code si le produit est vide. */
  const findLine = (kind: LineKind, code: string, product: string): LineNode | null => {
    const exact = lines.get(`${kind}|${lineKeyOf(code, product)}`);
    if (exact) return exact;
    const sameCode = linesByCode.get(`${kind}|${codeKey(code)}`) ?? [];
    if (product === "") return sameCode[0] ?? null;
    return null;
  };
  /**
   * Retourne la ligne (la crée si besoin). Une ligne connue sans produit adopte le produit d'une source qui
   * le précise (pas de doublon). `null` si le code appartient déjà à un autre client final.
   */
  const ensureLine = (owner: EndNode, kind: LineKind, longCode: string, product: string): LineNode | null => {
    const code = longCode.trim();
    const prod = product.trim();
    let node = findLine(kind, code, prod);
    if (!node && prod !== "") {
      const bare = (linesByCode.get(`${kind}|${codeKey(code)}`) ?? []).find((l) => l.product === "");
      if (bare) {
        lines.delete(`${kind}|${bare.lineKey}`);
        bare.product = prod;
        bare.lineKey = lineKeyOf(code, prod);
        lines.set(`${kind}|${bare.lineKey}`, bare);
        node = bare;
      }
    }
    if (node) {
      if (node.endKey !== owner.key) {
        note("CODE_OWNER_CONFLICT", `${code} → ${owner.label}`);
        return null;
      }
      return node;
    }
    node = new LineNode(owner.key, kind, code, prod, lineKeyOf(code, prod));
    lines.set(`${kind}|${node.lineKey}`, node);
    indexLine(node);
    registerCode(owner, code);
    return node;
  };

  const dim = inputs.dimension ?? null;
  const dimProjects: { owner: EndNode; project: DimensionData["projects"][number] }[] = [];

  // ============================================================ A. Classeur : clients finaux, facturés, codes
  if (dim) {
    for (const b of dim.billables) {
      const node = ensureBill(b.name, NAME.excel);
      node.legalName.offer(b.legalName, ATTR.excel);
      if (b.legalName) addBillAlias(node, b.legalName, "pennylane");
      if (b.pennylaneId) {
        node.pennylaneId.offer(b.pennylaneId, ATTR.excel);
        billByPennylane.set(b.pennylaneId, node);
      }
      node.country.offer(b.country, ATTR.excel);
      node.city.offer(b.city, ATTR.excel);
    }
    for (const p of dim.pennylane) {
      const node = billByPennylane.get(p.id) ?? findBill(p.name) ?? ensureBill(p.name, NAME.other);
      billByPennylane.set(p.id, node);
      node.pennylaneId.offer(p.id, ATTR.excel);
      node.delay.offer(p.paymentDays, ATTR.excel);
      node.country.offer(p.country, ATTR.excel);
      node.city.offer(p.city, ATTR.excel);
      node.legalName.offer(p.name, ATTR.excel + 0.5);
      addBillAlias(node, p.name, "pennylane");
    }
    for (const e of dim.endCustomers) {
      const node = ensureEnd(e.name, NAME.excel);
      node.shortCode.offer(e.shortCode, ATTR.excel);
      node.groupName.offer(e.groupName, ATTR.excel);
      node.country.offer(e.country, ATTR.excel);
      node.excelStatus.offer(
        e.active === false ? "inactive" : e.active === true ? "active" : null,
        ATTR.excel,
      );
      if (e.mainBillable) node.billable.offer(ensureBill(e.mainBillable, NAME.excel).key, LINK.excel);
      for (const other of e.otherNames) addEndAlias(node, other, "excel");
      node.prospectOnly = true;
    }
    for (const node of ends.values()) {
      const tri = node.shortCode.value?.toUpperCase();
      if (tri) trigrams.set(tri, (trigrams.get(tri) ?? new Set()).add(node));
    }
    for (const p of dim.projects) {
      const owner = ensureEnd(p.endCustomer, NAME.excel);
      dimProjects.push({ owner, project: p });
      for (const code of [
        p.baseCode,
        p.suCode ?? invoiceCodeOf(p.baseCode, "mrr"),
        p.psCode ?? invoiceCodeOf(p.baseCode, "ps"),
      ])
        registerCode(owner, code);
      if (p.shortCode) owner.shortCode.offer(p.shortCode, ATTR.excel + 0.1);
      if (p.mainBillable) owner.billable.offer(ensureBill(p.mainBillable, NAME.excel).key, LINK.excel + 0.1);
      if (!p.prospect) owner.prospectOnly = false;
    }
  }

  // ============================================================ B. Fact_Revenue : la base
  if (inputs.facts) {
    const usable = inputs.facts.filter((l) => !isAccrual(l) && norm(l.longCode) !== "");
    const reference = buildInvoiceReference(usable, null, today);

    type CodeAgg = { raw: Map<string, number>; ends: Map<string, Seen>; bills: Set<string> };
    type LineAgg = {
      ck: string;
      code: string;
      sub: string;
      category: string | null;
      project: string | null;
      latest: string;
      latestBill: string | null;
      latestVat: string | null;
      minStart: string | null;
      lastInvoice: string | null;
    };
    const byCode = new Map<string, CodeAgg>();
    const byLine = new Map<string, LineAgg>();
    // Noms vus en client facturé : un client final qui porte un de ces noms est probablement une erreur de saisie,
    // sauf s'il est aussi le client facturé de ce même code (client qui se facture lui-même).
    const billTexts = new Set<string>();
    for (const l of usable) {
      if (text(l.billableCustomer)) billTexts.add(norm(l.billableCustomer));
      const ck = codeKey(l.longCode);
      const date = l.invoiceDate ?? l.periodStartDate ?? "";
      const code = byCode.get(ck) ?? {
        raw: new Map<string, number>(),
        ends: new Map<string, Seen>(),
        bills: new Set<string>(),
      };
      const raw = (l.longCode as string).trim();
      code.raw.set(raw, (code.raw.get(raw) ?? 0) + 1);
      bump(code.ends, l.endCustomer, date);
      if (text(l.billableCustomer)) code.bills.add(norm(l.billableCustomer));
      byCode.set(ck, code);

      const lk = `${ck}|${norm(l.revenueSubCategory)}`;
      let agg = byLine.get(lk);
      if (!agg) {
        agg = {
          ck,
          code: raw,
          sub: text(l.revenueSubCategory) ?? "",
          category: null,
          project: null,
          latest: "",
          latestBill: null,
          latestVat: null,
          minStart: null,
          lastInvoice: null,
        };
        byLine.set(lk, agg);
      }
      if (date >= agg.latest) {
        agg.latest = date;
        agg.category = text(l.revenueCategory) ?? agg.category;
        agg.project = text(l.project) ?? agg.project;
        agg.latestBill = text(l.billableCustomer) ?? agg.latestBill;
        agg.latestVat = ratio(l.vatRate) ?? agg.latestVat;
      }
      const start = l.periodStartDate ?? l.invoiceDate;
      if (start && (!agg.minStart || start < agg.minStart)) agg.minStart = start;
      agg.lastInvoice = maxDate(agg.lastInvoice, l.invoiceDate ?? l.periodStartDate);
    }

    const isBillableName = (name: string) => findBill(name) !== null || billTexts.has(norm(name));
    // Propriétaire de chaque code : classeur, puis trigramme unique, puis client final le plus fréquent.
    const ownerOfFactCode = new Map<string, EndNode>();
    for (const [ck, agg] of byCode) {
      const raw = mostCommon(agg.raw) ?? ck;
      const excelOwner = ownerOfCode(raw);
      if (!invoicePrefix(raw) && !excelOwner) {
        note("OUT_OF_SCOPE", raw);
        continue;
      }
      let owner = excelOwner;
      if (!owner) {
        const candidates = trigrams.get(trigramOf(raw));
        if (candidates?.size === 1) owner = [...candidates][0];
      }
      if (!owner) {
        const top = modal(agg.ends);
        if (!top) continue;
        owner = findEnd(top.text);
        if (!owner) {
          // Aucun code ni classeur ne désigne ce client : créé d'après son nom, à relire.
          owner = ensureEnd(top.text, NAME.fact);
          const billable = isBillableName(top.text) && !agg.bills.has(norm(top.text));
          // Sans classeur, tout client final est créé d'après son nom : seul un nom suspect est signalé.
          if (billable) note("END_NAME_IS_BILLABLE", `${top.text} (${raw})`);
          else if (dim) note("END_FROM_NAME", `${top.text} (${raw})`);
        }
      }
      owner.prospectOnly = false;
      registerCode(owner, raw);
      ownerOfFactCode.set(ck, owner);
      // Les noms écartés sont des orthographes du client final : alias (sauf s'ils désignent un autre client final).
      for (const seen of agg.ends.values()) {
        if (norm(seen.text) === owner.key) continue;
        const existing = findEnd(seen.text);
        if (existing === owner) continue;
        if (existing) {
          note("ALIAS_CONFLICT", `${seen.text} (${raw}) → ${owner.label} / ${existing.label}`);
          continue;
        }
        if (isBillableName(seen.text) && !agg.bills.has(norm(seen.text)))
          note("END_NAME_IS_BILLABLE", `${seen.text} → ${owner.label} (${raw})`);
        addEndAlias(owner, seen.text, "fact_revenue");
      }
      const tri = trigramOf(raw);
      if (tri) owner.trigramCounts.set(tri, (owner.trigramCounts.get(tri) ?? 0) + 1);
    }

    for (const agg of byLine.values()) {
      const owner = ownerOfFactCode.get(agg.ck);
      if (!owner) continue;
      const prefix = invoicePrefix(agg.code);
      const kind: LineKind =
        prefix === "PS" ? "ps" : prefix === "SU" ? "mrr" : isServices(agg.category) ? "ps" : "mrr";
      const node = ensureLine(owner, kind, agg.code, agg.sub);
      if (!node) continue;
      node.hasInvoices = true;
      node.lastInvoice = maxDate(node.lastInvoice, agg.lastInvoice);
      owner.factLines++;
      owner.lastInvoice = maxDate(owner.lastInvoice, agg.lastInvoice);
      node.projectCode.offer(baseCodeOf(agg.code), ATTR.fact);
      node.projectName.offer(agg.project, ATTR.fact);
      node.category.offer(agg.category, ATTR.fact);
      if (kind === "mrr") {
        node.frequency.offer(
          asFrequency(reference.byCodeSub[codeSubKey(agg.code, agg.sub)]?.inferredMode),
          ATTR.fact,
        );
        if (agg.minStart) node.first.offer({ date: agg.minStart, fromFact: true }, ATTR.fact);
      }
      if (agg.latestBill) {
        const bill = findBill(agg.latestBill) ?? ensureBill(agg.latestBill, NAME.fact);
        bill.used = true;
        node.billable.offer(bill.key, LINK.fact);
        owner.billCounts.set(bill.key, (owner.billCounts.get(bill.key) ?? 0) + 1);
        if (agg.latestVat && (!bill.factVat || agg.latest > bill.factVat.date))
          bill.factVat = { date: agg.latest, rate: agg.latestVat };
      }
      if (agg.latestVat) factVatByLine.set(node, { date: agg.latest, rate: agg.latestVat });
    }
  }

  // ============================================================ A'. Classeur : projets (métadonnées, projets sans facture)
  for (const { owner, project: p } of dimProjects) {
    const endedByExcel = p.end !== null && p.end < today && p.active !== true;
    for (const kind of ["mrr", "ps"] as const) {
      const code =
        kind === "mrr"
          ? (p.suCode ?? invoiceCodeOf(p.baseCode, "mrr"))
          : (p.psCode ?? invoiceCodeOf(p.baseCode, "ps"));
      let targets = linesByCode.get(`${kind}|${codeKey(code)}`) ?? [];
      // Projet sans facture : une ligne MRR « à venir » (les PS n'existent qu'une fois facturés).
      if (targets.length === 0 && kind === "mrr" && !endedByExcel) {
        const created = ensureLine(owner, "mrr", code, "");
        targets = created ? [created] : [];
      }
      for (const node of targets) {
        node.projectCode.offer(p.baseCode, ATTR.excel);
        node.projectName.offer(p.name, ATTR.excel);
        if (endedByExcel) node.excelEnded = true;
        if (p.mainBillable && !node.hasInvoices) {
          node.billable.offer(ensureBill(p.mainBillable, NAME.excel).key, LINK.excel);
        }
      }
    }
  }

  // ============================================================ C1. Versions MRR (Neon)
  for (const r of inputs.mrr ?? []) {
    const client = text(r.client);
    const code = text(r.projectCode) ?? "";
    if (!client && !code) continue;
    let owner = code ? ownerOfCode(code) : null;
    owner ??= client ? findEnd(client) : null;
    if (!owner && client) {
      owner = ensureEnd(client, NAME.other);
      if (owner.factLines === 0) owner.prospectOnly = true;
    }
    if (!owner) continue;
    if (client && !addEndAlias(owner, client, "mrr"))
      note("ALIAS_CONFLICT", `${client} (${code || "sans code"}) → ${owner.label}`);
    if (!code) continue;
    // Un code de base (IDF-FR-XXX) désigne la ligne de facture du même projet : pas de doublon avec Fact_Revenue.
    const node = ensureLine(owner, r.kind, invoiceCodeOf(code, r.kind), text(r.product) ?? "");
    if (!node) continue;
    const rank = r.origin === "fact_revenue" ? ATTR.fact : ATTR.mrr;
    node.projectName.offer(r.projectName, rank);
    node.vat.offer(ratio(r.vatPercent), rank);
    if (r.kind === "mrr") {
      node.frequency.offer(asFrequency(r.frequency), rank);
      if (r.origin !== "fact_revenue" && r.startDate)
        node.first.offer({ date: r.startDate, fromFact: false }, rank);
    }
  }

  // ============================================================ C2. Compléments de facturation (Neon)
  for (const c of inputs.completions ?? []) {
    const customer = text(c.customer);
    const code = text(c.projectCode) ?? "";
    const v = c.values;
    if (!customer && !code) continue;
    let owner = code ? ownerOfCode(code) : null;
    owner ??= customer ? findEnd(customer) : null;
    if (!owner && customer) {
      owner = ensureEnd(customer, NAME.other);
      if (owner.factLines === 0) owner.prospectOnly = true;
    }
    if (!owner) continue;
    if (customer && !addEndAlias(owner, customer, "billing"))
      note("ALIAS_CONFLICT", `${customer} (${code || "sans code"}) → ${owner.label}`);
    const billable = text(v.billableCustomer);
    const bill = billable ? (findBill(billable) ?? ensureBill(billable, NAME.other)) : null;
    if (bill) bill.used = true;
    const vat = ratio(v.vatRate);
    const delay = typeof v.paymentDelayDays === "number" ? v.paymentDelayDays : null;
    if (!code) {
      if (bill) owner.billable.offer(bill.key, LINK.completion);
      bill?.vat.offer(vat, ATTR.completion);
      bill?.delay.offer(delay, ATTR.completion);
      continue;
    }
    const kind: LineKind = isServices(v.revenueCategory) || invoicePrefix(code) === "PS" ? "ps" : "mrr";
    const node = ensureLine(owner, kind, invoiceCodeOf(code, kind), text(v.revenueSubCategory) ?? "");
    if (!node) continue;
    if (bill) {
      node.billable.offer(bill.key, LINK.completion);
      bill.vat.offer(vat, ATTR.completion);
      bill.delay.offer(delay, ATTR.completion);
    } else {
      node.vat.offer(vat, ATTR.completion);
      node.delay.offer(delay, ATTR.completion);
    }
    node.category.offer(v.revenueCategory, ATTR.completion);
    node.deal.offer(v.dealStatus, ATTR.completion);
    if (kind === "mrr") {
      node.frequency.offer(asFrequency(v.billingMode), ATTR.completion);
      if (v.anchorDate) node.first.offer({ date: v.anchorDate, fromFact: false }, ATTR.completion);
    }
  }

  // ============================================================ C3. Première version de la base clients (Neon)
  const deferredVat: { owner: EndNode; vat: string | null; delay: number | null; rank: number }[] = [];
  for (const l of inputs.legacy?.customers ?? []) {
    const rank = l.edited ? ATTR.edited : ATTR.seeded;
    const linkRank = l.edited ? LINK.edited : LINK.seeded;
    let end = findEnd(l.name);
    let bill = findBill(l.name);
    if (!end && !bill && l.edited) {
      // Fiche créée à la main : client final si elle porte des lignes, sinon client facturé.
      if (l.lineCount > 0) {
        end = ensureEnd(l.name, NAME.other);
        end.prospectOnly = end.factLines === 0;
      } else bill = ensureBill(l.name, NAME.other);
    }
    if (end) {
      if (l.edited) {
        const status: EndCustomerStatus | null =
          l.status === "inactive" ? "inactive" : l.status === "prospect" ? "prospect" : "active";
        end.explicitStatus.offer(status, rank);
      }
      end.groupName.offer(l.groupName, rank);
      end.shortCode.offer(l.shortCode, rank);
      end.notes.offer(l.notes, rank);
      if (!bill) end.country.offer(l.country, rank);
      if (l.billableName) {
        const target = findBill(l.billableName) ?? (l.edited ? ensureBill(l.billableName, NAME.other) : null);
        if (target) end.billable.offer(target.key, linkRank);
      }
    }
    if (bill) {
      bill.vat.offer(ratio(l.vatRate), rank);
      bill.regime.offer(l.vatRegime as VatRegime | null, rank);
      bill.delay.offer(l.paymentDelayDays, rank);
      bill.pennylaneId.offer(l.pennylaneCustomerId, rank);
      bill.country.offer(l.country, rank);
      bill.notes.offer(l.notes, rank);
    } else if (end && l.edited && (l.vatRate || l.paymentDelayDays !== null)) {
      deferredVat.push({ owner: end, vat: ratio(l.vatRate), delay: l.paymentDelayDays, rank });
    }
    for (const a of l.aliases) {
      // Seuls les alias décidés à la main (ajout, fusion) sont repris ; les autres viennent des factures.
      if (a.source !== "manual" && a.source !== "merge") continue;
      if (end) addEndAlias(end, a.alias, "legacy");
      else if (bill) addBillAlias(bill, a.alias, "legacy");
    }
  }
  for (const l of inputs.legacy?.lines ?? []) {
    const code = text(l.projectCode);
    if (!code) continue;
    let owner = ownerOfCode(code) ?? findEnd(l.customerName);
    if (!owner && l.edited) owner = ensureEnd(l.customerName, NAME.other);
    if (!owner) continue;
    // Un code de base (IDF-FR-XXX) importé du classeur désigne la ligne de facture du même projet.
    const invoiceCode = invoicePrefix(code) ? code : invoiceCodeOf(code, l.kind);
    let node = findLine(l.kind, code, l.product) ?? findLine(l.kind, invoiceCode, l.product);
    if (!node && l.edited) node = ensureLine(owner, l.kind, invoiceCode, l.product);
    if (!node) continue;
    const rank = l.edited ? ATTR.edited : ATTR.seeded;
    node.vat.offer(ratio(l.vatRate), rank);
    node.delay.offer(l.paymentDelayDays, rank);
    node.category.offer(l.revenueCategory, rank);
    node.deal.offer(l.dealStatus, rank);
    node.projectName.offer(l.projectName, rank);
    if (l.kind === "mrr") {
      node.frequency.offer(asFrequency(l.frequency), rank);
      if (l.firstBillingDate) node.first.offer({ date: l.firstBillingDate, fromFact: false }, rank);
    }
    if (l.edited) node.explicitStatus.offer(l.status === "ended" ? "ended" : "active", rank);
  }

  // ============================================================ D. Finalisation
  const recent = (date: string | null) => date !== null && diffDays(date, today) <= RECENT_DAYS;
  const billOf = (key: string | null | undefined) => (key ? (bills.get(key) ?? null) : null);

  // Client facturé principal d'un client final : à défaut, le plus fréquent dans ses lignes facturées.
  for (const end of ends.values()) {
    let topKey: string | null = null;
    let topN = 0;
    for (const [key, n] of end.billCounts)
      if (n > topN) {
        topKey = key;
        topN = n;
      }
    end.billable.offer(topKey, LINK.fact);
    const tri = mostCommon(end.trigramCounts);
    end.shortCode.offer(tri, ATTR.fact);
  }
  for (const d of deferredVat) {
    const bill = billOf(d.owner.billable.value);
    bill?.vat.offer(d.vat, d.rank);
    bill?.delay.offer(d.delay, d.rank);
  }
  // TVA observée : celle de la facture la plus récente adressée au client facturé.
  for (const bill of bills.values()) if (bill.factVat) bill.vat.offer(bill.factVat.rate, ATTR.fact);

  const endOf = (key: string) => ends.get(key) as EndNode;
  const outLines: SeedLine[] = [];
  const sortedLines = [...lines.values()].sort(
    (a, b) =>
      endOf(a.endKey).label.localeCompare(endOf(b.endKey).label, "fr") ||
      a.kind.localeCompare(b.kind) ||
      a.longCode.localeCompare(b.longCode, "fr") ||
      a.product.localeCompare(b.product, "fr"),
  );
  for (const node of sortedLines) {
    const owner = endOf(node.endKey);
    const ownBill = billOf(node.billable.value);
    const mainBill = billOf(owner.billable.value);
    // La ligne ne désigne un client facturé que s'il diffère de celui du client final.
    const billable = ownBill && ownBill !== mainBill ? ownBill : null;
    const effective = billable ?? mainBill;
    let vat = node.vat.value;
    const observed = factVatByLine.get(node);
    if (!vat && observed && effective?.factVat && observed.rate !== effective.factVat.rate)
      vat = observed.rate;
    const effectiveVat = effective?.vat.value ?? null;
    if (vat && effectiveVat && parseVatRate(vat) === parseVatRate(effectiveVat)) vat = null;
    let delay = node.delay.value;
    if (delay !== null && effective?.delay.value === delay) delay = null;
    const status: LineStatus =
      node.explicitStatus.value ??
      (recent(node.lastInvoice) ? "active" : node.excelEnded || node.hasInvoices ? "ended" : "active");
    const first = node.first.value;
    outLines.push({
      endCustomer: owner.label,
      billable: billable?.label ?? null,
      kind: node.kind,
      longCode: node.longCode,
      projectCode: node.projectCode.value,
      projectName: node.projectName.value,
      product: node.product,
      frequency: node.kind === "mrr" ? node.frequency.value : null,
      firstBillingDate: node.kind === "mrr" ? (first?.date ?? null) : null,
      firstBillingSource: node.kind === "mrr" && first ? (first.fromFact ? "invoice" : "manual") : null,
      vatRate: vat,
      paymentDelayDays: delay,
      revenueCategory: node.category.value,
      dealStatus: node.deal.value,
      status,
      notes: node.notes.value,
    });
  }

  const usedBills = new Set<string>();
  for (const end of ends.values()) if (end.billable.value) usedBills.add(end.billable.value);
  for (const node of lines.values()) if (node.billable.value) usedBills.add(node.billable.value);

  const outEnds: SeedEnd[] = [...ends.values()]
    .sort((a, b) => a.label.localeCompare(b.label, "fr"))
    .map((end) => {
      const recentInvoice = recent(end.lastInvoice);
      const status: EndCustomerStatus =
        end.explicitStatus.value ??
        (recentInvoice
          ? "active"
          : (end.excelStatus.value ??
            (end.factLines > 0 ? "inactive" : end.prospectOnly ? "prospect" : "active")));
      return {
        name: end.label,
        shortCode: end.shortCode.value,
        groupName: end.groupName.value,
        country: end.country.value,
        status,
        billable: billOf(end.billable.value)?.label ?? null,
        notes: end.notes.value,
        aliases: [...end.aliases.values()],
      };
    });

  const outBills: SeedBillable[] = [...bills.values()]
    .sort((a, b) => a.label.localeCompare(b.label, "fr"))
    .map((bill) => {
      if (usedBills.has(bill.key) || bill.used) {
        if (!bill.pennylaneId.value) note("BILLABLE_NO_PENNYLANE", bill.label);
      } else note("BILLABLE_UNUSED", bill.label);
      return {
        name: bill.label,
        legalName: bill.legalName.value,
        status: bill.status.value ?? "active",
        pennylaneCustomerId: bill.pennylaneId.value,
        country: bill.country.value,
        city: bill.city.value,
        vatRate: bill.vat.value,
        vatRegime: bill.regime.value,
        paymentDelayDays: bill.delay.value,
        notes: bill.notes.value,
        aliases: [...bill.aliases.values()],
      };
    });

  const anomalies: Anomaly[] = [...notes.entries()]
    .map(([code, v]) => ({ code, count: v.count, examples: v.examples }))
    .sort((a, b) => a.code.localeCompare(b.code));
  return { seed: { endCustomers: outEnds, billables: outBills, lines: outLines }, anomalies };
}
