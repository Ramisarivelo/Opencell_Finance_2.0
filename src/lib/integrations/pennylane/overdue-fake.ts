import { addDays, type IsoDate } from "@/lib/core/dates";
import type { PennylaneConfig } from "@/lib/server/env";

/**
 * Faux Pennylane (factures clients) : sert aux tests (réponses HTTP simulées) et
 * au développement local (`OVERDUE_DEV_FIXTURE=1`, jamais sur Vercel). Il imite
 * `GET /customer_invoices` avec `filter` JSON et curseur, les lignes, les clients
 * et `/changelogs/customer_invoices`. Chaque modification horodate `updated_at`.
 */

export const FAKE_COMPANY = { id: "990001", name: "Opencell (démonstration)" };

export const FAKE_CONFIG: PennylaneConfig = {
  baseUrl: "https://fake.pennylane.local/api/external/v2",
  apiToken: "fake-token",
  companyId: FAKE_COMPANY.id,
  environment: "sandbox",
  readOnly: true,
  dryRun: true,
  allowProductionWrites: false,
};

type Raw = Record<string, unknown>;

export type FakeInvoiceSpec = {
  id?: number;
  number?: string;
  customerId: number;
  issued: IsoDate;
  due: IsoDate;
  /** [TTC, TVA] par ligne. */
  lines: [string, string][];
  remaining?: string;
  total?: string;
  status?: string;
};

type StoredInvoice = { raw: Raw; lines: Raw[] };

export class FakePennylaneBackend {
  readonly invoices = new Map<string, StoredInvoice>();
  readonly customers = new Map<string, string>();
  private readonly deletions: { id: string; at: string }[] = [];
  private nextId = 5001;
  private nextLineId = 90_000;
  /** Journal des requêtes (assertions de tests). */
  readonly requests: { path: string; params: Record<string, string> }[] = [];
  /** Taille de page simulée. */
  pageSize = 100;
  /** Simule un refus du filtre `status` (HTTP 400). */
  rejectStatusFilter = false;

  constructor(private readonly clock: () => Date = () => new Date()) {}

  private stamp(): string {
    return this.clock().toISOString();
  }

  addCustomer(id: number, name: string) {
    this.customers.set(String(id), name);
  }

  addInvoice(spec: FakeInvoiceSpec): string {
    const id = String(spec.id ?? this.nextId++);
    if (spec.id && spec.id >= this.nextId) this.nextId = spec.id + 1;
    const lines = spec.lines.map(([gross, tax]) => ({
      id: this.nextLineId++,
      currency_amount: gross,
      currency_tax: tax,
    }));
    const total = spec.total ?? String(spec.lines.reduce((acc, [gross]) => acc + Number(gross), 0));
    const raw: Raw = {
      id: Number(id),
      invoice_number:
        spec.number ?? `F-${spec.issued.slice(0, 4)}-${String(Number(id) - 4900).padStart(4, "0")}`,
      date: spec.issued,
      deadline: spec.due,
      status: spec.status ?? "late",
      paid: spec.status === "paid",
      draft: false,
      credit_note: false,
      currency: "EUR",
      currency_amount: total,
      remaining_amount_with_tax: spec.status === "paid" ? "0" : (spec.remaining ?? total),
      customer: { id: spec.customerId },
      updated_at: this.stamp(),
    };
    this.invoices.set(id, { raw, lines });
    return id;
  }

  /** Règlement total : statut payé, solde nul. */
  markPaid(id: string) {
    const invoice = this.invoices.get(id);
    if (!invoice) throw new Error(`Facture inconnue : ${id}`);
    Object.assign(invoice.raw, {
      status: "paid",
      paid: true,
      remaining_amount_with_tax: "0",
      updated_at: this.stamp(),
    });
  }

  /** Règlement partiel : nouveau solde. */
  setRemaining(id: string, remaining: string) {
    const invoice = this.invoices.get(id);
    if (!invoice) throw new Error(`Facture inconnue : ${id}`);
    Object.assign(invoice.raw, {
      status: "partially_paid",
      remaining_amount_with_tax: remaining,
      updated_at: this.stamp(),
    });
  }

  setDeadline(id: string, due: IsoDate) {
    const invoice = this.invoices.get(id);
    if (!invoice) throw new Error(`Facture inconnue : ${id}`);
    Object.assign(invoice.raw, { deadline: due, updated_at: this.stamp() });
  }

  remove(id: string) {
    this.invoices.delete(id);
    this.deletions.push({ id, at: this.stamp() });
  }

  private matches(
    raw: Raw,
    clauses: { field: string; operator: string; value: string | string[] }[],
  ): boolean {
    return clauses.every(({ field, operator, value }) => {
      const actual = raw[field] === undefined || raw[field] === null ? "" : String(raw[field]);
      switch (operator) {
        case "eq":
          return actual === String(value);
        case "not_eq":
          return actual !== String(value);
        case "lt":
          return actual < String(value);
        case "lteq":
          return actual <= String(value);
        case "gt":
          return actual > String(value);
        case "gteq":
          return actual >= String(value);
        case "in":
          return (Array.isArray(value) ? value : value.split(",")).includes(actual);
        case "not_in":
          return !(Array.isArray(value) ? value : value.split(",")).includes(actual);
        default:
          throw new Error(`Opérateur inconnu : ${operator}`);
      }
    });
  }

  private page(items: Raw[], params: Record<string, string>) {
    const start = params.cursor ? Number(params.cursor) : 0;
    const end = Math.min(items.length, start + this.pageSize);
    return {
      items: structuredClone(items.slice(start, end)),
      has_more: end < items.length,
      next_cursor: end < items.length ? String(end) : null,
    };
  }

  /** Répond à une requête GET : `{ status, body }`. */
  handle(path: string, params: Record<string, string>): { status: number; body: unknown } {
    this.requests.push({ path, params });
    if (path === "/me") return { status: 200, body: { company: FAKE_COMPANY } };
    const customer = /^\/customers\/(\d+)$/.exec(path);
    if (customer) {
      const name = this.customers.get(customer[1]);
      return name === undefined
        ? { status: 404, body: { error: "not_found" } }
        : { status: 200, body: { id: Number(customer[1]), name } };
    }
    const lines = /^\/customer_invoices\/(\d+)\/invoice_lines$/.exec(path);
    if (lines) {
      const invoice = this.invoices.get(lines[1]);
      return invoice
        ? { status: 200, body: this.page(invoice.lines, params) }
        : { status: 404, body: { error: "not_found" } };
    }
    if (path === "/customer_invoices") {
      const clauses = params.filter
        ? (JSON.parse(params.filter) as { field: string; operator: string; value: string | string[] }[])
        : [];
      if (this.rejectStatusFilter && clauses.some((c) => c.field === "status")) {
        return { status: 400, body: { error: "invalid filter" } };
      }
      const items = [...this.invoices.values()]
        .map((entry) => entry.raw)
        .filter((raw) => this.matches(raw, clauses))
        .sort((a, b) => Number(a.id) - Number(b.id));
      return { status: 200, body: this.page(items, params) };
    }
    if (path === "/changelogs/customer_invoices") {
      const since = params.start_date ?? "";
      const items = this.deletions
        .filter((entry) => entry.at >= since)
        .map((entry) => ({ id: Number(entry.id), operation: "delete", processed_at: entry.at }));
      return { status: 200, body: this.page(items, params) };
    }
    return { status: 404, body: { error: "not_found" } };
  }

  /** `fetch` compatible `PennylaneClient` (injection `options.fetch`). */
  readonly fetch: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const prefix = new URL(FAKE_CONFIG.baseUrl).pathname;
    const params = Object.fromEntries(url.searchParams.entries());
    const result = this.handle(url.pathname.slice(prefix.length), params);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { "Content-Type": "application/json" },
    });
  };
}

const CUSTOMERS: [number, string][] = [
  [101, "Orange Business"],
  [102, "SFR Entreprises"],
  [103, "Bouygues Telecom"],
  [104, "Free Pro"],
  [105, "Lyca Mobile"],
  [106, "Telefónica España"],
];

/** Jeu de démonstration : retards de 12 à 400 jours, un règlement partiel, une facture payée. */
export function seedDemoBackend(backend: FakePennylaneBackend, today: IsoDate) {
  for (const [id, name] of CUSTOMERS) backend.addCustomer(id, name);
  const ago = (days: number) => addDays(today, -days);
  const specs: FakeInvoiceSpec[] = [
    { customerId: 101, issued: ago(42), due: ago(12), lines: [["14400", "2400"]] },
    {
      customerId: 102,
      issued: ago(55),
      due: ago(25),
      lines: [
        ["3600", "600"],
        ["1200", "200"],
      ],
    },
    { customerId: 103, issued: ago(70), due: ago(40), lines: [["27000", "4500"]], remaining: "13500" },
    { customerId: 101, issued: ago(85), due: ago(55), lines: [["8400", "1400"]] },
    {
      customerId: 104,
      issued: ago(105),
      due: ago(75),
      lines: [
        ["2160", "360"],
        ["540", "90"],
        ["300", "50"],
      ],
    },
    { customerId: 105, issued: ago(115), due: ago(85), lines: [["9600", "1600"]] },
    { customerId: 106, issued: ago(150), due: ago(120), lines: [["45000", "0"]] },
    { customerId: 102, issued: ago(180), due: ago(150), lines: [["6000", "1000"]], remaining: "2500" },
    { customerId: 103, issued: ago(230), due: ago(200), lines: [["18000", "3000"]] },
    { customerId: 105, issued: ago(430), due: ago(400), lines: [["4800", "800"]] },
    { customerId: 104, issued: ago(60), due: ago(30), lines: [["1800", "300"]], status: "paid" },
    {
      customerId: 101,
      issued: ago(10),
      due: addDays(today, 20),
      lines: [["7200", "1200"]],
      status: "upcoming",
    },
    {
      customerId: 106,
      issued: ago(30),
      due: ago(5),
      lines: [
        ["3000", "500"],
        ["600", "100"],
      ],
    },
    { customerId: 105, issued: ago(20), due: ago(2), lines: [["1500", "250"]] },
  ];
  for (const spec of specs) backend.addInvoice(spec);
}
