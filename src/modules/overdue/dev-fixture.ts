import "server-only";
import { addDays, type IsoDate } from "@/lib/core/dates";
import type { PennylaneReader } from "./extraction";

/**
 * Jeu de démonstration Pennylane pour le développement local, actif seulement
 * avec `OVERDUE_DEV_FIXTURE=1`, hors production et hors Vercel. Il passe par
 * le même pipeline d'extraction par lots que l'API réelle.
 */
export function overdueFixtureEnabled(): boolean {
  return (
    process.env.OVERDUE_DEV_FIXTURE === "1" && process.env.NODE_ENV !== "production" && !process.env.VERCEL
  );
}

export const FIXTURE_COMPANY = { id: "990001", name: "Opencell (démonstration)" };

const CUSTOMERS: Record<string, string> = {
  "101": "Orange Business",
  "102": "SFR Entreprises",
  "103": "Bouygues Telecom",
  "104": "Free Pro",
  "105": "Lyca Mobile",
  "106": "Telefónica España",
  "107": "",
};

type Spec = {
  customer: string;
  issuedAgo: number;
  dueAgo: number;
  lines: [string, string][];
  remaining?: string;
  paid?: boolean;
  total?: string;
};

// [TTC, TVA] par ligne ; échéance exprimée en jours avant aujourd'hui.
const SPECS: Spec[] = [
  { customer: "101", issuedAgo: 42, dueAgo: 12, lines: [["14400", "2400"]] },
  {
    customer: "102",
    issuedAgo: 55,
    dueAgo: 25,
    lines: [
      ["3600", "600"],
      ["1200", "200"],
    ],
  },
  { customer: "103", issuedAgo: 70, dueAgo: 40, lines: [["27000", "4500"]], remaining: "13500" },
  { customer: "101", issuedAgo: 85, dueAgo: 55, lines: [["8400", "1400"]] },
  {
    customer: "104",
    issuedAgo: 105,
    dueAgo: 75,
    lines: [
      ["2160", "360"],
      ["540", "90"],
      ["300", "50"],
    ],
  },
  { customer: "105", issuedAgo: 115, dueAgo: 85, lines: [["9600", "1600"]] },
  { customer: "106", issuedAgo: 150, dueAgo: 120, lines: [["45000", "0"]] },
  { customer: "102", issuedAgo: 180, dueAgo: 150, lines: [["6000", "1000"]], remaining: "2500" },
  { customer: "103", issuedAgo: 230, dueAgo: 200, lines: [["18000", "3000"]] },
  { customer: "105", issuedAgo: 430, dueAgo: 400, lines: [["4800", "800"]] },
  { customer: "104", issuedAgo: 60, dueAgo: 30, lines: [["1800", "300"]], paid: true },
  { customer: "101", issuedAgo: 10, dueAgo: -20, lines: [["7200", "1200"]] },
  { customer: "106", issuedAgo: 90, dueAgo: 60, lines: [["5000", "0"]], total: "5400" },
  { customer: "107", issuedAgo: 70, dueAgo: 45, lines: [["1000", "0"]] },
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class FixturePennylane implements PennylaneReader {
  private readonly invoices: Record<string, unknown>[];
  private readonly lines = new Map<string, Record<string, unknown>[]>();

  constructor(
    today: IsoDate,
    private readonly pageSize = 4,
    private readonly delayMs = 40,
  ) {
    let lineId = 90_000;
    this.invoices = SPECS.map((spec, index) => {
      const id = String(5001 + index);
      const lines = spec.lines.map(([gross, tax]) => ({
        id: lineId++,
        currency_amount: gross,
        currency_tax: tax,
      }));
      this.lines.set(id, lines);
      const total = spec.total ?? String(spec.lines.reduce((acc, [gross]) => acc + Number(gross), 0));
      const remaining = spec.paid ? "0" : (spec.remaining ?? total);
      return {
        id: Number(id),
        invoice_number: `F-${today.slice(0, 4)}-${String(index + 101).padStart(4, "0")}`,
        date: addDays(today, -spec.issuedAgo),
        deadline: addDays(today, -spec.dueAgo),
        paid: spec.paid ?? false,
        draft: false,
        credit_note: false,
        currency: "EUR",
        currency_amount: total,
        remaining_amount_with_tax: remaining,
        customer: { id: Number(spec.customer) },
      };
    });
  }

  async getCurrentCompany() {
    return FIXTURE_COMPANY;
  }

  async get<T>(path: string, params?: Record<string, unknown>): Promise<T> {
    await sleep(this.delayMs);
    const customer = /^\/customers\/(\d+)$/.exec(path);
    if (customer) return { id: Number(customer[1]), name: CUSTOMERS[customer[1]] ?? "" } as T;
    const lines = /^\/customer_invoices\/(\d+)\/invoice_lines$/.exec(path);
    const items = lines ? (this.lines.get(lines[1]) ?? []) : this.invoices;
    const start = params?.cursor ? Number(params.cursor) : 0;
    const end = Math.min(items.length, start + this.pageSize);
    return {
      items: structuredClone(items.slice(start, end)),
      has_more: end < items.length,
      next_cursor: end < items.length ? String(end) : null,
    } as T;
  }
}
