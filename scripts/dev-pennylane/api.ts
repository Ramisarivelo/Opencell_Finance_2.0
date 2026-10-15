// biome-ignore-all lint/suspicious/noAssignInExpressions: routeur à expressions régulières, jeu d’essai de développement
/**
 * Faux Pennylane API v2 pour le développement local et les tests (aucun jeton réel).
 *
 * Jeu de données déterministe, filtres `filter=[{field,operator,value}]`, pagination
 * par curseur, 429 optionnel. Aucune dépendance applicative (TypeScript effaçable
 * uniquement) : utilisé par `server.mjs` (serveur HTTP local) et par les tests Vitest.
 *
 * Jeu de données (clôture de référence 2026-09) :
 *  - PCA déjà publiée au 2026-08-31 (écriture 9002) ; FAE publiées au 2026-07-31 (9003) et 2026-08-31 (9001).
 *  - 120 factures clients de 2024-10 à 2026-09 avec périodes variées (annuel, semestriel,
 *    trimestriel, mensuel, période terminée, sans période).
 */

type Obj = Record<string, unknown>;
export type MockResponse = { status: number; body: unknown; headers?: Record<string, string> };

export type FakeOptions = {
  /** Au plus `max` requêtes par fenêtre de `windowMs`, sinon 429 + Retry-After. */
  rateLimit?: { max: number; windowMs: number };
  /** Nombre de factures générées. */
  invoices?: number;
};

const COMPANY = { id: "mock-company", name: "Opencell (simulation locale)" };

const CUSTOMERS = [
  "ACME SAS",
  "Globex France",
  "Initech SARL",
  "Umbrella Santé",
  "Soylent Foods",
  "Stark Industries",
  "Wayne Enterprises",
  "Hooli Cloud",
];

const CATEGORY_LABELS = ["SUTST-FR-T20", "SUTST-FR-T21", "OCLIC-FR-A01", "OCSUP-FR-A02", "OCSRV-FR-S03"];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function lastDayOf(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function frDay(year: number, month: number, day: number): string {
  return `${pad(day)}/${pad(month)}/${year}`;
}

function isoDay(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** Ajoute `count` mois à (année, mois) et retourne (année, mois). */
function shift(year: number, month: number, count: number): [number, number] {
  const index = year * 12 + (month - 1) + count;
  return [Math.floor(index / 12), (index % 12) + 1];
}

type Line = Obj & { id: string };
type Invoice = { head: Obj; lines: Line[]; categories: Obj[] };

function buildInvoices(count: number): Invoice[] {
  const invoices: Invoice[] = [];
  for (let i = 0; i < count; i++) {
    const [year, month] = shift(2024, 10, i % 24);
    const day = Math.min(1 + (i % 5) * 6, lastDayOf(year, month));
    const customerIndex = i % CUSTOMERS.length;
    const id = String(5000 + i);
    const kind = i % 6;
    const lines: Line[] = [];
    const amount = (500 + ((i * 137) % 4500)).toFixed(2);
    const line = (n: number, label: string, ht: string, extra: Obj = {}): Line => ({
      id: `${id}${n}`,
      label,
      currency: "EUR",
      currency_amount_before_tax: ht,
      currency_tax: (Number(ht) * 0.2).toFixed(2),
      currency_amount: (Number(ht) * 1.2).toFixed(2),
      ...extra,
    });
    if (kind === 0) {
      // Licence annuelle facturée d'avance : période à cheval sur les clôtures.
      lines.push(
        line(1, `Licence Cloud | du ${frDay(year, month, 1)} au ${frDay(year + 1, month, 1)}`, amount),
      );
    } else if (kind === 1) {
      // Semestriel, dates d'imputation fournies par Pennylane.
      const [ey, em] = shift(year, month, 6);
      lines.push(
        line(1, "Support applicatif", amount, {
          imputation_dates: { start_date: isoDay(year, month, 1), end_date: isoDay(ey, em, 1) },
        }),
      );
    } else if (kind === 2) {
      // Trimestriel, souvent déjà terminé à la clôture.
      const [ey, em] = shift(year, month, 3);
      lines.push(
        line(1, `Maintenance | ${frDay(year, month, 1)} - ${frDay(ey, em, lastDayOf(ey, em))}`, amount),
        line(
          2,
          `Option sauvegarde | ${frDay(year, month, 1)} - ${frDay(ey, em, lastDayOf(ey, em))}`,
          "120.00",
        ),
      );
    } else if (kind === 3) {
      // Mensuel : exclu du PCA.
      lines.push(
        line(
          1,
          `Abonnement | ${["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"][month - 1]} ${year}`,
          amount,
        ),
      );
    } else if (kind === 4) {
      // Sans période lisible : quarantaine.
      lines.push(line(1, "Formation sur site", amount), line(2, "Frais de déplacement", "85.50"));
    } else {
      // Annuel avec règle d'abonnement, deux lignes dont une sans HT exploitable.
      lines.push(
        line(1, `Licence Premium | du ${frDay(year, month, 1)} au ${frDay(year + 1, month, 1)}`, amount, {
          billing_recurring_rule: { rule_type: "yearly", interval: 1 },
        }),
      );
    }
    const category = CATEGORY_LABELS[i % CATEGORY_LABELS.length];
    invoices.push({
      head: {
        id,
        invoice_number: `F-${year}${pad(month)}-${String(i + 1).padStart(4, "0")}`,
        date: isoDay(year, month, day),
        currency: "EUR",
        draft: false,
        customer: { id: String(300 + customerIndex), url: `/customers/${300 + customerIndex}` },
        invoice_lines: { url: `/customer_invoices/${id}/invoice_lines` },
        categories: { url: `/customer_invoices/${id}/categories` },
      },
      lines,
      categories: [{ id: String(100 + (i % CATEGORY_LABELS.length)), weight: "1" }],
    });
    void category;
  }
  return invoices;
}

type EntryLine = {
  id: string;
  ledger_entry: { id: string };
  journal: { id: string };
  ledger_account: { id: string };
  date: string;
  label: string;
  debit: string;
  credit: string;
};

export class FakePennylane {
  readonly requests: { method: string; path: string; query: Record<string, string> }[] = [];
  private readonly options: FakeOptions;
  private readonly invoices: Invoice[];
  private readonly accounts: Obj[] = [
    { id: "10", number: "706", label: "Prestations de services", enabled: true },
    { id: "11", number: "7069", label: "Prestations (autres)", enabled: true },
    { id: "12", number: "4871", label: "Produits constatés d'avance", enabled: true },
    { id: "13", number: "4181", label: "Clients - factures à établir", enabled: true },
    { id: "14", number: "44587", label: "TVA sur factures à établir", enabled: true },
    { id: "15", number: "411", label: "Clients", enabled: true },
  ];
  private readonly journals: Obj[] = [
    { id: "1", code: "SIT", label: "Situation" },
    { id: "2", code: "SI", label: "Situation intermédiaire" },
  ];
  private readonly groups: Obj[] = [
    { id: "1", label: "Destination P&L" },
    { id: "2", label: "Département" },
  ];
  private readonly categories: Obj[] = CATEGORY_LABELS.map((label, i) => ({
    id: String(100 + i),
    label,
    weight: "1",
    category_group: { id: "1" },
  }));
  private entries: (Obj & { id: string })[] = [];
  private lines: EntryLine[] = [];
  private lineCategories = new Map<string, Obj[]>();
  private nextId = 9100;
  private hits: number[] = [];

  constructor(options: FakeOptions = {}) {
    this.options = options;
    this.invoices = buildInvoices(options.invoices ?? 120);
    this.seedLedger();
  }

  private addEntry(
    id: string,
    date: string,
    label: string,
    piece: string,
    lines: [string, string, string, string, string?][],
  ) {
    this.entries.push({ id, date, label, piece_number: piece, journal: { id: "1" }, journal_id: "1" });
    lines.forEach(([account, debit, credit, lineLabel, category], index) => {
      const lineId = `${id}${index + 1}`;
      this.lines.push({
        id: lineId,
        ledger_entry: { id },
        journal: { id: "1" },
        ledger_account: { id: account },
        date,
        label: lineLabel,
        debit,
        credit,
      });
      if (category) this.lineCategories.set(lineId, [{ id: category, weight: "1" }]);
    });
  }

  private seedLedger() {
    // FAE août (9001) : trois prestations, format « prestation \ période \ client ».
    const fae: [string, string, string, string, string][] = [
      ["Licence Cloud \\ du 01/09/2026 au 30/09/2026 \\ ACME SAS", "1000.00", "200.00", "1200.00", "100"],
      ["Support \\ du 01/08/2026 au 31/10/2026 \\ Globex France", "2500.00", "500.00", "3000.00", "101"],
      ["Formation \\ du 15/09/2026 au 15/09/2026 \\ Initech SARL", "750.00", "0.00", "750.00", "102"],
    ];
    const faeLines: [string, string, string, string, string?][] = [];
    for (const [label, ht, vat, ttc, category] of fae) {
      faeLines.push(["10", "0.00", ht, label, category]);
      faeLines.push(["13", ttc, "0.00", label]);
      if (vat !== "0.00") faeLines.push(["14", "0.00", vat, label]);
    }
    this.addEntry("9001", "2026-08-31", "Opencell FAE 2026-08", "OPENCELL-FAE-2026-08", faeLines);
    // FAE juillet (9003), plus ancienne.
    this.addEntry("9003", "2026-07-31", "Opencell FAE 2026-07", "OPENCELL-FAE-2026-07", [
      ["10", "0.00", "800.00", "Licence Cloud \\ du 01/08/2026 au 31/08/2026 \\ ACME SAS", "100"],
      ["13", "960.00", "0.00", "Licence Cloud \\ du 01/08/2026 au 31/08/2026 \\ ACME SAS"],
      ["14", "0.00", "160.00", "Licence Cloud \\ du 01/08/2026 au 31/08/2026 \\ ACME SAS"],
    ]);
    // PCA août (9002) : débit 706, crédit 4871.
    this.addEntry("9002", "2026-08-31", "Opencell PCA 2026-08", "OPENCELL-PCA-2026-08", [
      ["10", "4200.00", "0.00", "ACME SA F-202506-0001", "100"],
      ["12", "0.00", "4200.00", "ACME SA F-202506-0001"],
    ]);
  }

  // ----------------------------------------------------------------- routage

  private page(items: Obj[], query: Record<string, string>): Obj {
    const limit = Math.min(Number(query.limit ?? 20) || 20, 1000);
    const start = Number(query.cursor ? Buffer.from(query.cursor, "base64").toString() : 0);
    const slice = items.slice(start, start + limit);
    const hasMore = start + limit < items.length;
    return {
      items: slice,
      has_more: hasMore,
      next_cursor: hasMore ? Buffer.from(String(start + limit)).toString("base64") : null,
    };
  }

  private applyFilter<T extends Obj>(
    items: T[],
    query: Record<string, string>,
    field: (item: T, name: string) => unknown,
  ): T[] {
    if (!query.filter) return items;
    let filters: { field: string; operator: string; value: unknown }[];
    try {
      filters = JSON.parse(query.filter);
    } catch {
      throw new HttpError(400, "filter invalide");
    }
    return items.filter((item) =>
      filters.every((f) => {
        const actual = field(item, f.field);
        if (actual === undefined) throw new HttpError(400, `Champ de filtre inconnu : ${f.field}`);
        const a = String(actual);
        const v = Array.isArray(f.value) ? f.value.map(String) : String(f.value);
        switch (f.operator) {
          case "eq":
            return a === v;
          case "not_eq":
            return a !== v;
          case "in":
            return Array.isArray(v) && v.includes(a);
          case "lt":
            return a < String(v);
          case "lteq":
            return a <= String(v);
          case "gt":
            return a > String(v);
          case "gteq":
            return a >= String(v);
          default:
            throw new HttpError(400, `Opérateur inconnu : ${f.operator}`);
        }
      }),
    );
  }

  handle(method: string, path: string, query: Record<string, string>, body?: unknown): MockResponse {
    this.requests.push({ method, path, query });
    const now = Date.now();
    const limit = this.options.rateLimit;
    if (limit) {
      this.hits = this.hits.filter((t) => now - t < limit.windowMs);
      if (this.hits.length >= limit.max) {
        return { status: 429, body: { error: "rate limited" }, headers: { "Retry-After": "1" } };
      }
      this.hits.push(now);
    }
    try {
      return { status: 200, body: this.route(method, path.replace(/^\/api\/external\/v2/, ""), query, body) };
    } catch (error) {
      if (error instanceof HttpError) return { status: error.status, body: { error: error.message } };
      throw error;
    }
  }

  private route(method: string, path: string, query: Record<string, string>, body?: unknown): unknown {
    let m: RegExpExecArray | null;
    if (method === "GET") {
      if (path === "/me") return { company: COMPANY, user: { id: "u1" } };
      if (path === "/journals") return this.page(this.journals, query);
      if (path === "/ledger_accounts") {
        const items = this.applyFilter(this.accounts, query, (a, f) => a[f]);
        return this.page(items, query);
      }
      if (path === "/category_groups") return this.page(this.groups, query);
      if (path === "/categories") return this.page(this.categories, query);
      if ((m = /^\/categories\/(\d+)$/.exec(path))) return this.byId(this.categories, m[1]);
      if ((m = /^\/category_groups\/(\d+)$/.exec(path))) return this.byId(this.groups, m[1]);
      if (path === "/customers") {
        const all = CUSTOMERS.map((name, i) => ({ id: String(300 + i), name }));
        return this.page(
          this.applyFilter(all, query, (c, f) => c[f as "id"]),
          query,
        );
      }
      if ((m = /^\/customers\/(\d+)$/.exec(path))) {
        const index = Number(m[1]) - 300;
        if (!CUSTOMERS[index]) throw new HttpError(404, "client inconnu");
        return { id: m[1], name: CUSTOMERS[index] };
      }
      if (path === "/customer_invoices") {
        const heads = this.invoices.map((i) => i.head);
        return this.page(
          this.applyFilter(heads, query, (h, f) => h[f]),
          query,
        );
      }
      if ((m = /^\/customer_invoices\/(\d+)\/invoice_lines$/.exec(path))) {
        return this.page(this.invoice(m[1]).lines, query);
      }
      if ((m = /^\/customer_invoices\/(\d+)\/categories$/.exec(path))) {
        return this.page(this.invoice(m[1]).categories, query);
      }
      if (path === "/changelogs/customer_invoices") return { items: [], has_more: false, next_cursor: null };
      if (path === "/ledger_entries") {
        const items = this.applyFilter(this.entries, query, (e, f) =>
          f === "journal_id" ? e.journal_id : e[f],
        );
        return this.page(items, query);
      }
      if ((m = /^\/ledger_entries\/(\d+)$/.exec(path))) return this.byId(this.entries, m[1]);
      if ((m = /^\/ledger_entries\/(\d+)\/ledger_entry_lines$/.exec(path))) {
        return this.page(
          this.lines.filter((l) => l.ledger_entry.id === m?.[1]),
          query,
        );
      }
      if (path === "/ledger_entry_lines") {
        const items = this.applyFilter(this.lines as unknown as Obj[], query, (l, f) => {
          const line = l as unknown as EntryLine;
          if (f === "journal_id") return line.journal.id;
          if (f === "ledger_account_id") return line.ledger_account.id;
          if (f === "ledger_entry_id") return line.ledger_entry.id;
          return (line as unknown as Obj)[f];
        });
        return this.page(items, query);
      }
      if ((m = /^\/ledger_entry_lines\/(\d+)\/categories$/.exec(path))) {
        return this.page(this.lineCategories.get(m[1]) ?? [], query);
      }
      throw new HttpError(404, `Ressource inconnue : ${path}`);
    }
    if (method === "POST" && path === "/ledger_entries") {
      const payload = body as {
        date: string;
        journal_id: number;
        label: string;
        piece_number: string;
        ledger_entry_lines: { ledger_account_id: number; debit: string; credit: string; label: string }[];
      };
      const id = String(this.nextId++);
      this.entries.push({
        id,
        date: payload.date,
        label: payload.label,
        piece_number: payload.piece_number,
        journal: { id: String(payload.journal_id) },
        journal_id: String(payload.journal_id),
      });
      payload.ledger_entry_lines.forEach((l, i) => {
        this.lines.push({
          id: `${id}${i + 1}`,
          ledger_entry: { id },
          journal: { id: String(payload.journal_id) },
          ledger_account: { id: String(l.ledger_account_id) },
          date: payload.date,
          label: l.label,
          debit: l.debit,
          credit: l.credit,
        });
      });
      return { id: Number(id), ...payload };
    }
    if (method === "PUT" && (m = /^\/ledger_entry_lines\/(\d+)\/categories$/.exec(path))) {
      this.lineCategories.set(m[1], body as Obj[]);
      return {};
    }
    throw new HttpError(404, `Ressource inconnue : ${method} ${path}`);
  }

  private invoice(id: string): Invoice {
    const found = this.invoices.find((i) => i.head.id === id);
    if (!found) throw new HttpError(404, "facture inconnue");
    return found;
  }

  private byId(items: Obj[], id: string): Obj {
    const found = items.find((item) => String(item.id) === id);
    if (!found) throw new HttpError(404, "introuvable");
    return found;
  }

  /** Nombre d'appels par chemin normalisé (identifiants remplacés), pour les mesures. */
  countByPath(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const request of this.requests) {
      const key = `${request.method} ${request.path.replace(/\/\d+/g, "/:id")}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
