import { addMonths, type IsoDate, type IsoMonth, lastDay } from "@/lib/core/dates";
import { D, type Dec, toDecimal } from "@/lib/core/money";
import type { Row } from "@/modules/cutoff/core/types";
import { allPages, EXPECTED_JOURNAL_CODE } from "./cutoff-publishing";
import type { PennylaneReader } from "./cutoff-types";
import { runPool } from "./pool";

/**
 * Lectures du grand livre Pennylane pour le cut-off (lecture seule).
 *
 * - contrôle d'existence d'une écriture PCA / FAE à une clôture (bloquant) ;
 * - détection de la dernière FAE publiée (fin de mois la plus récente) ;
 * - lecture des lignes FAE du grand livre (vue de contrôle et grille de départ).
 */

type Obj = Record<string, unknown>;
export type LedgerType = "PCA" | "FAE";

/** Comptes qui caractérisent une écriture et sens attendu de leurs lignes. */
const SIGNATURE_ACCOUNTS: Record<LedgerType, { number: string; side: "debit" | "credit" }[]> = {
  PCA: [{ number: "4871", side: "credit" }],
  FAE: [
    { number: "4181", side: "debit" },
    { number: "706", side: "credit" },
    { number: "44587", side: "credit" },
  ],
};
/** Comptes propres à la FAE (jamais touchés par le PCA) : sondage rapide du dernier mois FAE. */
const FAE_MARKER_NUMBERS = ["4181", "44587"];

export type ExistingEntry = {
  id: string;
  date: string;
  label: string;
  pieceNumber: string;
  journalCode: string;
  /** Total des crédits de l'écriture (chaîne décimale), « — » si illisible. */
  amount: string | null;
  /** Comment l'écriture a été reconnue. */
  matchedBy: ("opencell" | "libelle" | "compte")[];
  url: string | null;
};

export type ExistingEntryCheck = {
  type: LedgerType;
  closingDate: IsoDate;
  entries: ExistingEntry[];
  requests: number;
};

/** Lien vers l'écriture dans Pennylane (gabarit d'interface, non garanti par l'API). */
export function ledgerEntryUrl(companyId: string | undefined, id: string, raw?: Obj): string | null {
  const given = raw?.public_url ?? raw?.url ?? raw?.pennylane_url;
  if (typeof given === "string" && /^https:\/\//.test(given) && !/\/api\//.test(given)) return given;
  if (!companyId) return null;
  return `https://app.pennylane.com/companies/${encodeURIComponent(companyId)}/accounting/ledger_entries/${encodeURIComponent(id)}`;
}

function text(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim();
}

function amountOf(value: unknown): Dec {
  try {
    return toDecimal(value) ?? new D(0);
  } catch {
    return new D(0);
  }
}

function nested(row: Obj, key: string): string {
  const value = row[key];
  if (value && typeof value === "object") return text((value as Obj).id);
  return "";
}

export function entryIdOfLine(line: Obj): string {
  return nested(line, "ledger_entry") || text(line.ledger_entry_id);
}

function filterParam(filters: { field: string; operator: string; value: unknown }[]): string {
  return JSON.stringify(filters);
}

export async function journalIdByCode(reader: PennylaneReader, code: string): Promise<string> {
  const journals = (await allPages(reader, "/journals")).filter((journal) => text(journal.code) === code);
  if (journals.length !== 1) {
    throw new Error(
      journals.length === 0
        ? `Journal ${code} introuvable dans Pennylane.`
        : `Plusieurs journaux ${code} dans Pennylane : contrôle impossible.`,
    );
  }
  return text(journals[0].id);
}

export async function accountIdsByNumber(
  reader: PennylaneReader,
  numbers: string[],
): Promise<Record<string, (string | number)[]>> {
  const accounts = await allPages(reader, "/ledger_accounts", {
    filter: filterParam([{ field: "number", operator: "in", value: numbers }]),
  });
  const result: Record<string, (string | number)[]> = {};
  for (const account of accounts) {
    const number = text(account.number);
    if (!numbers.includes(number)) continue;
    result[number] = [...(result[number] ?? []), account.id as string | number];
  }
  return result;
}

/** Libellé / pièce reconnus comme une écriture de ce type pour ce mois. */
function conventionMatch(type: LedgerType, month: IsoMonth, entry: Obj): "opencell" | "libelle" | null {
  const label = text(entry.label);
  const piece = text(entry.piece_number);
  if (piece === `OPENCELL-${type}-${month}` || label === `Opencell ${type} ${month}`) return "opencell";
  const word = new RegExp(`(^|[^A-Za-z])${type}([^A-Za-z]|$)`, "i");
  if (word.test(label) || word.test(piece)) return "libelle";
  return null;
}

/**
 * Écritures déjà présentes dans Pennylane pour cette clôture : par convention de
 * libellé / numéro de pièce dans le journal, ou par lignes sur les comptes
 * caractéristiques (4871 pour le PCA ; 4181, 706, 44587 pour la FAE).
 */
export async function findExistingEntries(
  reader: PennylaneReader,
  input: { type: LedgerType; closingDate: IsoDate; companyId?: string },
): Promise<ExistingEntryCheck> {
  const { type, closingDate } = input;
  let requests = 0;
  const counting: PennylaneReader = {
    get: (path, params) => {
      requests++;
      return reader.get(path, params);
    },
  };
  const month = closingDate.slice(0, 7);
  const journalId = await journalIdByCode(counting, EXPECTED_JOURNAL_CODE[type]);
  const entries = await allPages(counting, "/ledger_entries", {
    filter: filterParam([
      { field: "date", operator: "eq", value: closingDate },
      { field: "journal_id", operator: "eq", value: journalId },
    ]),
  });
  const found = new Map<string, { raw: Obj | null; by: Set<"opencell" | "libelle" | "compte"> }>();
  for (const entry of entries) {
    const by = conventionMatch(type, month, entry);
    if (by) found.set(text(entry.id), { raw: entry, by: new Set([by]) });
  }
  const signature = SIGNATURE_ACCOUNTS[type];
  const ids = await accountIdsByNumber(
    counting,
    signature.map((item) => item.number),
  );
  const accountIds = Object.values(ids).flat();
  if (accountIds.length) {
    const lines = await allPages(counting, "/ledger_entry_lines", {
      filter: filterParam([
        { field: "date", operator: "eq", value: closingDate },
        { field: "journal_id", operator: "eq", value: journalId },
        { field: "ledger_account_id", operator: "in", value: accountIds },
      ]),
    });
    const numberOfId = new Map<string, string>();
    for (const [number, list] of Object.entries(ids)) for (const id of list) numberOfId.set(text(id), number);
    for (const line of lines) {
      const account = line.ledger_account as Obj | undefined;
      const number = text(account?.number) || numberOfId.get(text(account?.id ?? line.ledger_account_id));
      const side = signature.find((item) => item.number === number)?.side;
      // Seul le sens caractéristique du compte compte (ex. 706 au crédit, pas le débit d'un PCA).
      if (!side || amountOf(line[side]).isZero()) continue;
      const entryId = entryIdOfLine(line);
      if (!entryId) continue;
      const known = found.get(entryId) ?? {
        raw: entries.find((entry) => text(entry.id) === entryId) ?? null,
        by: new Set(),
      };
      known.by.add("compte");
      found.set(entryId, known);
    }
  }
  const result: ExistingEntry[] = [];
  for (const [id, info] of [...found].slice(0, 25)) {
    let raw = info.raw;
    if (!raw) raw = (await counting.get<Obj>(`/ledger_entries/${id}`)) ?? {};
    let amount: string | null = null;
    try {
      const lines = await allPages(counting, `/ledger_entries/${id}/ledger_entry_lines`);
      amount = lines.reduce((total, line) => total.plus(amountOf(line.credit)), new D(0)).toFixed(2);
    } catch {
      amount = null;
    }
    result.push({
      id,
      date: text(raw.date) || closingDate,
      label: text(raw.label),
      pieceNumber: text(raw.piece_number),
      journalCode: EXPECTED_JOURNAL_CODE[type],
      amount,
      matchedBy: [...info.by],
      url: ledgerEntryUrl(input.companyId, id, raw),
    });
  }
  return { type, closingDate, entries: result, requests };
}

// ---------------------------------------------------------------- FAE précédente

export type PreviousFae = {
  /** Mois de la dernière FAE trouvée avant la clôture, ou null. */
  month: IsoMonth | null;
  date: IsoDate | null;
  /** Mois sondés (de la clôture - 1 vers le passé). */
  probed: number;
  requests: number;
};

/**
 * Dernier mois de fin de mois portant une FAE dans le grand livre, strictement
 * avant le mois de clôture. Sonde par mois (un appel, une ligne) sur les comptes
 * propres à la FAE, six mois à la fois, jusqu'à `maxLookback` mois.
 */
export async function detectPreviousFae(
  reader: PennylaneReader,
  closingMonth: IsoMonth,
  maxLookback = 36,
): Promise<PreviousFae> {
  let requests = 0;
  const counting: PennylaneReader = {
    get: (path, params) => {
      requests++;
      return reader.get(path, params);
    },
  };
  const journalId = await journalIdByCode(counting, EXPECTED_JOURNAL_CODE.FAE);
  const ids = Object.values(await accountIdsByNumber(counting, FAE_MARKER_NUMBERS)).flat();
  if (!ids.length) return { month: null, date: null, probed: 0, requests };
  let probed = 0;
  const group = 6;
  for (let start = 1; start <= maxLookback; start += group) {
    const months = Array.from({ length: Math.min(group, maxLookback - start + 1) }, (_, i) =>
      addMonths(closingMonth, -(start + i)),
    );
    const hits = new Set<IsoMonth>();
    const { error } = await runPool(
      months,
      async (month) => {
        const payload = await counting.get<{ items?: unknown[] }>("/ledger_entry_lines", {
          limit: 1,
          filter: filterParam([
            { field: "date", operator: "eq", value: lastDay(month) },
            { field: "journal_id", operator: "eq", value: journalId },
            { field: "ledger_account_id", operator: "in", value: ids },
          ]),
        });
        if (!Array.isArray(payload?.items)) throw new Error("Lecture du grand livre illisible.");
        if (payload.items.length > 0) hits.add(month);
      },
      { concurrency: 3 },
    );
    if (error) throw error;
    probed += months.length;
    const latest = [...hits].sort().at(-1);
    if (latest) return { month: latest, date: lastDay(latest), probed, requests };
  }
  return { month: null, date: null, probed, requests };
}

// ---------------------------------------------------------------- lignes FAE

export type FaeLedgerCategory = { group: string; label: string };
export type FaeLedgerLine = {
  lineId: string;
  entryId: string;
  date: IsoDate;
  account: string;
  label: string;
  debit: string;
  credit: string;
  categories: FaeLedgerCategory[];
};

type CategoryIndex = Map<string, FaeLedgerCategory>;

async function categoryIndex(reader: PennylaneReader): Promise<CategoryIndex> {
  const groups = new Map<string, string>();
  for (const group of await allPages(reader, "/category_groups")) {
    groups.set(text(group.id), text(group.label ?? group.name));
  }
  const index: CategoryIndex = new Map();
  for (const category of await allPages(reader, "/categories")) {
    const group = (category.category_group as Obj | null | undefined) ?? {};
    index.set(text(category.id), {
      label: text(category.label),
      group: groups.get(text(group.id)) ?? text(group.label ?? group.name),
    });
  }
  return index;
}

/**
 * Lignes FAE d'une fin de mois (706 / 4181 / 44587 du journal SIT) avec leurs
 * catégories analytiques. Le libellé de la ligne vient de la ligne elle-même :
 * aucun appel par écriture. Les catégories sont lues ligne par ligne sur les
 * seules lignes produit (706), en parallèle borné.
 */
export async function loadFaeLedgerLines(
  reader: PennylaneReader,
  date: IsoDate,
  options: { concurrency?: number } = {},
): Promise<{ lines: FaeLedgerLine[]; requests: number }> {
  let requests = 0;
  const counting: PennylaneReader = {
    get: (path, params) => {
      requests++;
      return reader.get(path, params);
    },
  };
  const journalId = await journalIdByCode(counting, EXPECTED_JOURNAL_CODE.FAE);
  const byNumber = await accountIdsByNumber(counting, ["706", "4181", "44587"]);
  const numberOfId = new Map<string, string>();
  for (const [number, list] of Object.entries(byNumber))
    for (const id of list) numberOfId.set(text(id), number);
  const ids = Object.values(byNumber).flat();
  if (!ids.length) return { lines: [], requests };
  const raw = await allPages(counting, "/ledger_entry_lines", {
    filter: filterParam([
      { field: "date", operator: "eq", value: date },
      { field: "journal_id", operator: "eq", value: journalId },
      { field: "ledger_account_id", operator: "in", value: ids },
    ]),
  });
  const shaped: FaeLedgerLine[] = raw.map((line) => {
    const account = line.ledger_account as Obj | undefined;
    return {
      lineId: text(line.id),
      entryId: entryIdOfLine(line),
      date: text(line.date) || date,
      account: text(account?.number) || numberOfId.get(text(account?.id ?? line.ledger_account_id)) || "",
      label: text(line.label),
      debit: amountOf(line.debit).toFixed(2),
      credit: amountOf(line.credit).toFixed(2),
      categories: [],
    };
  });
  // Forme d'une ligne FAE : produit et TVA au crédit, créance au débit. Écarte par exemple le
  // débit 706 d'un PCA de la même fin de mois et du même journal.
  const side = { "706": "credit", "44587": "credit", "4181": "debit" } as const;
  const lines = shaped.filter((line) => {
    const expected = side[line.account as keyof typeof side];
    return expected !== undefined && !amountOf(line[expected]).isZero();
  });
  const products = lines.filter((line) => line.account === "706" && !amountOf(line.credit).isZero());
  if (products.length) {
    const index = await categoryIndex(counting);
    const embedded = new Map(raw.map((line) => [text(line.id), line.categories]));
    const { error } = await runPool(
      products,
      async (line) => {
        let items = embedded.get(line.lineId);
        if (!Array.isArray(items)) {
          items = await allPages(
            counting,
            `/ledger_entry_lines/${encodeURIComponent(line.lineId)}/categories`,
          );
        }
        line.categories = (items as Obj[]).map((item) => {
          const known = index.get(text(item.id));
          const group = (item.category_group as Obj | null | undefined) ?? {};
          return {
            label: text(item.label) || known?.label || "",
            group: text(group.label ?? group.name) || known?.group || "",
          };
        });
      },
      { concurrency: options.concurrency },
    );
    if (error) throw error;
  }
  return { lines, requests };
}

const DESTINATION_PL = "Destination P&L";

function frDateToIso(value: string): IsoDate | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{2}|\d{4})$/.exec(value);
  if (!match) return null;
  const year = match[3].length === 2 ? `20${match[3]}` : match[3];
  const iso = `${year}-${match[2]}-${match[1]}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso ? null : iso;
}

export type FaeStartRows = { rows: Row[]; issues: string[] };

/**
 * Grille de départ à partir d'une FAE du grand livre (port de `prepare_fae_input`).
 * Une ligne par crédit 706 ; client et période sont lus dans le libellé
 * « prestation \ période \ client » ; le taux de TVA est déduit de la ligne 44587
 * de même écriture et de même libellé. Rien n'est inventé : champ absent ou
 * ambigu = cellule vide et motif dans `issues`.
 */
export function faeRowsFromLedger(lines: FaeLedgerLine[]): FaeStartRows {
  const rows: Row[] = [];
  const issues: string[] = [];
  const vatByGroup = new Map<string, Dec>();
  const htByGroup = new Map<string, Dec>();
  const key = (line: FaeLedgerLine) => `${line.entryId}\u0000${line.label}`;
  for (const line of lines) {
    if (line.account === "44587") {
      vatByGroup.set(key(line), (vatByGroup.get(key(line)) ?? new D(0)).plus(amountOf(line.credit)));
    }
    if (line.account === "706") {
      htByGroup.set(key(line), (htByGroup.get(key(line)) ?? new D(0)).plus(amountOf(line.credit)));
    }
  }
  for (const line of lines) {
    if (line.account !== "706") continue;
    const amount = amountOf(line.credit);
    if (!amount.gt(0)) {
      issues.push(`Ligne ${line.lineId} : montant HT nul, négatif ou invalide, non chargée.`);
      continue;
    }
    const label = line.label.trim();
    const parts = label
      .split(/[\\|]/)
      .map((part) => part.trim())
      .filter(Boolean);
    const client = parts.length >= 3 ? parts[parts.length - 1] : "";
    const dates = label.match(/\b\d{2}\/\d{2}\/(?:\d{4}|\d{2})\b/g) ?? [];
    let start: IsoDate | null = null;
    let end: IsoDate | null = null;
    if (dates.length === 2) {
      start = frDateToIso(dates[0]);
      end = frDateToIso(dates[1]);
      if (!start || !end || start > end) {
        start = null;
        end = null;
        issues.push(`Ligne ${line.lineId} : période invalide dans le libellé, dates laissées vides.`);
      }
    }
    const destination = line.categories.filter((c) => c.group === DESTINATION_PL && c.label);
    const analytic = destination.length === 1 ? destination[0].label : "";
    if (!client || !analytic || !label) {
      issues.push(
        `Ligne ${line.lineId} : client, libellé ou code analytique absent ou ambigu, saisie obligatoire avant génération.`,
      );
    }
    const ht = htByGroup.get(key(line));
    const vat = vatByGroup.get(key(line)) ?? new D(0);
    const rate = ht?.gt(0) ? vat.div(ht).toDecimalPlaces(4, D.ROUND_HALF_UP).toFixed() : "";
    rows.push({
      Client: client || null,
      "Libellé facture": label,
      "Montant HT": amount.toFixed(2),
      "Code analytique": analytic || null,
      "TVA %": rate || null,
      "N° compte": "706",
      "Date début": start,
      "Date fin": end,
      "Date facturation anticipée": null,
      Raisons: null,
      Actions: null,
      Source: `Pennylane ${line.date} / ligne ${line.lineId}`,
    });
  }
  return { rows, issues };
}
