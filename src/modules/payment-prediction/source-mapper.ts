/** INT02 mapping only. No estimator and no implicit client identity resolution. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { toDecimal, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { CONTRACT_VERSION, type PredictionRequest, PredictionRequestSchema } from "./contracts";
import { type ExtractedSources, type RawRow, rowsHash, SOURCE_COLUMNS } from "./source-rows";
import { summarizeSource } from "./source-summary";

export type ClientDirectory = Readonly<Record<string, string>>;
export type ImportIssue = { stream: "history" | "forecast"; code: string; rows: RawRow[] };
export type MappingContext = Pick<
  PredictionRequest,
  "runId" | "closingDate" | "modelVersion" | "rulesVersion" | "featureVersion"
> & { extractedAt: string };
const OPTIONAL_SOURCE_COLUMNS = new Set([
  "Invoice ID",
  "Invoice Line ID",
  "Key",
  "Date payment expected",
  "Date paid",
  "Due date",
]);
const REQUIRED_SOURCE_COLUMNS = SOURCE_COLUMNS.filter((column) => !OPTIONAL_SOURCE_COLUMNS.has(column));
const text = (value: unknown): string | null => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new Error("TEXT_INVALID");
  if (value.trim().length > 256) throw new Error("TEXT_TOO_LONG");
  return value.trim().normalize("NFC") || null;
};
export const clientDirectoryKey = (name: string) => name.trim().normalize("NFC");
const date = (value: unknown) => {
  const s = text(value);
  if (s === null) return null;
  if (
    !z.iso.date().safeParse(s).success &&
    !z.iso.datetime({ local: true, offset: true }).safeParse(s).success
  )
    throw new Error("DATE_INVALID");
  return s.slice(0, 10);
};
const one = <T>(items: T[]): T | null => (new Set(items).size === 1 ? items[0] : null);
const hash = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const sortObject = (row: object) =>
  JSON.stringify(Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))));
type Common = PredictionRequest["historicalInvoices"][number];
type Future = PredictionRequest["forecastEvents"][number];

type Normalized = {
  attributes: Omit<Common, "source" | "paymentStatus" | "datePaid" | "invoiceId"> & {
    invoiceId: string | null;
  };
  source: string;
  status: string | null;
  scenario: string | null;
  paid: string | null;
  expected: string | null;
  currency: string | null;
  amount: string | null;
  raw: RawRow;
};
function normalize(raw: RawRow, clients: ClientDirectory): Normalized {
  if (REQUIRED_SOURCE_COLUMNS.some((c) => !(c in raw))) throw new Error("COLUMNS_MISSING");
  const customer = text(raw["End customer"]);
  const clientId = customer === null ? null : clients[clientDirectoryKey(customer)];
  if (!clientId || typeof clientId !== "string" || clientId.length > 256 || !clientId.trim())
    throw new Error("CLIENT_UNRESOLVED");
  const invoiceDate = date(raw["Invoice date"]);
  if (!invoiceDate) throw new Error("INVOICE_DATE_MISSING");
  const currency = text(raw.Currency)?.toUpperCase() ?? null;
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) throw new Error("CURRENCY_INVALID");
  let number: ReturnType<typeof toDecimal>;
  try {
    if (typeof raw["Base Amount Ex VAT"] === "string" && raw["Base Amount Ex VAT"].includes("%"))
      throw new Error("percentage");
    number = toDecimal(raw["Base Amount Ex VAT"]);
  } catch {
    throw new Error("AMOUNT_INVALID");
  }
  if (number !== null && number.decimalPlaces() > 2) throw new Error("AMOUNT_PRECISION_REVIEW");
  const status = text(raw["Payment status"]);
  return {
    attributes: {
      clientId,
      invoiceId: text(raw["Invoice ID"]),
      invoiceLineId: text(raw["Invoice Line ID"]),
      sourceKey: text(raw.Key),
      invoiceDate,
      billableCustomer: text(raw["Billable customer"]),
      shortCode: text(raw["Short code"]),
      periodStartDate: date(raw["Period start date"]),
      periodEndDate: date(raw["Period end date"]),
      project: text(raw.Project),
      longCode: text(raw["Long code"]),
      revenueCategory: text(raw["Revenue category"]),
      revenueSubCategory: text(raw["Revenue sub-category"]),
      dueDate: date(raw["Due date"]),
      paymentTerms: text(raw["Payment terms"]),
    },
    source: text(raw.Source)?.toLowerCase() ?? "",
    status: status?.toLowerCase() ?? null,
    scenario: text(raw.Scenario),
    paid: date(raw["Date paid"]),
    expected: date(raw["Date payment expected"]),
    currency,
    amount: number?.toFixed(2) ?? null,
    raw,
  };
}

export function mapPredictionSources(
  sources: ExtractedSources,
  context: MappingContext,
  clients: ClientDirectory,
) {
  for (const stream of ["history", "forecast"] as const) {
    const part = sources[stream];
    if (
      part.expectedRows !== part.rows.length ||
      part.receivedRows !== part.rows.length ||
      part.sha256 !== rowsHash(part.rows)
    )
      throw new Error("MAPPING_SOURCE_INTEGRITY_MISMATCH");
  }
  const reviews: ImportIssue[] = [],
    excluded: ImportIssue[] = [];
  const historicalInvoices: Common[] = [],
    forecastEvents: Future[] = [];
  const blockedEvents = new Set<string>();
  const hgroups = new Map<string, Normalized[]>(),
    fgroups = new Map<string, Normalized[]>();
  const review = (stream: ImportIssue["stream"], code: string, rows: RawRow[]) => {
    reviews.push({ stream, code, rows });
    if (stream === "forecast") {
      for (const raw of rows) {
        try {
          const name = text(raw["End customer"]);
          const client = name === null ? null : clients[clientDirectoryKey(name)];
          const tuple = [
            text(raw["Billable customer"]),
            client,
            text(raw["Short code"]),
            text(raw["Long code"]),
            text(raw.Project),
            text(raw["Revenue category"]),
            date(raw["Invoice date"]),
            date(raw["Period start date"]),
            date(raw["Period end date"]),
          ];
          if (tuple.every((v) => v != null)) blockedEvents.add(`evt-v1:${hash(tuple)}`);
        } catch {
          /* An unresolved identity stays in its own review. */
        }
      }
    }
  };
  const exclude = (stream: ImportIssue["stream"], code: string, raw: RawRow) => {
    excluded.push({ stream, code, rows: [raw] });
  };
  for (const stream of ["history", "forecast"] as const) {
    for (const raw of sources[stream].rows) {
      // Excluded sources/statuses must not be guessed into the eligible population.
      const source = typeof raw.Source === "string" ? raw.Source.trim().toLowerCase() : "";
      if (!(stream === "history" ? ["legacy", "pennylane"].includes(source) : source === "forecast")) {
        exclude(stream, "SOURCE_OUT_OF_SCOPE", raw);
        continue;
      }
      const type = typeof raw.TransType === "string" ? raw.TransType.trim().toLowerCase() : "";
      if (stream === "history") {
        if (!type) {
          review(stream, "HISTORY_TYPE_UNKNOWN", [raw]);
          continue;
        }
        if (type !== "invoice") {
          exclude(stream, "HISTORY_NOT_INVOICE", raw);
          continue;
        }
      } else if (type !== "forecast") {
        if (!type) review(stream, "FORECAST_TYPE_UNKNOWN", [raw]);
        else exclude(stream, "FORECAST_NOT_FORECAST", raw);
        continue;
      }
      const status =
        typeof raw["Payment status"] === "string" ? raw["Payment status"].trim().toLowerCase() : null;
      if (!["paid", "unpaid"].includes(status ?? "")) {
        review(stream, "STATUS_UNKNOWN", [raw]);
        continue;
      }
      if (stream === "forecast" && status === "paid") {
        exclude(stream, "FORECAST_ALREADY_PAID", raw);
        continue;
      }
      let n: Normalized;
      try {
        n = normalize(raw, clients);
      } catch (error) {
        review(stream, error instanceof Error ? error.message : "INVALID_ROW", [raw]);
        continue;
      }
      const a = n.attributes;
      if (stream === "history") {
        if (a.invoiceDate > context.closingDate) {
          exclude(stream, "HISTORY_FUTURE_INVOICE", raw);
          continue;
        }
        if (!a.invoiceId) {
          review(stream, "HISTORY_ID_MISSING", [raw]);
          continue;
        }
        if (n.status === "paid" && !n.paid) {
          review(stream, "PAID_DATE_MISSING", [raw]);
          continue;
        }
        if (n.paid && (n.paid > context.closingDate || n.paid < a.invoiceDate || n.status !== "paid")) {
          review(stream, "HISTORY_PAYMENT_NOT_QUALIFIED_ASOF", [raw]);
          continue;
        }
        const key = JSON.stringify([n.source, a.invoiceId]);
        hgroups.set(key, [...(hgroups.get(key) ?? []), n]);
      } else {
        if (a.invoiceDate <= context.closingDate) {
          exclude(stream, "FORECAST_NOT_FUTURE", raw);
          continue;
        }
        if (n.paid !== null) {
          review(stream, "FORECAST_HAS_REAL_PAID_DATE", [raw]);
          continue;
        }
        const key = [
          a.billableCustomer,
          a.clientId,
          a.shortCode,
          a.longCode,
          a.project,
          a.revenueCategory,
          a.invoiceDate,
          a.periodStartDate,
          a.periodEndDate,
        ];
        if (key.some((v) => v === null) || !n.scenario) {
          review(stream, "FORECAST_IDENTITY_INCOMPLETE", [raw]);
          continue;
        }
        // Structured tuple, not delimiter concatenation: prevents ambiguous key collisions.
        const event = `evt-v1:${hash(key)}`;
        fgroups.set(event, [...(fgroups.get(event) ?? []), n]);
      }
    }
  }
  let collapsedHistoryRows = 0,
    collapsedForecastRows = 0;
  const crossSources = new Map<string, Set<string>>();
  for (const group of hgroups.values()) {
    const invoice = group[0].attributes.invoiceId as string;
    const seen = crossSources.get(invoice) ?? new Set<string>();
    seen.add(group[0].source);
    crossSources.set(invoice, seen);
  }
  for (const group of hgroups.values()) {
    const first = group[0];
    const original = group.map((n) => n.raw);
    const invalidSibling = reviews.some(
      (issue) =>
        issue.stream === "history" &&
        issue.rows.some(
          (r) =>
            String(r["Invoice ID"] ?? "").trim() === first.attributes.invoiceId &&
            String(r.Source ?? "")
              .trim()
              .toLowerCase() === first.source,
        ),
    );
    if (invalidSibling || (crossSources.get(first.attributes.invoiceId as string)?.size ?? 0) > 1) {
      review("history", "HISTORY_INVOICE_INCOMPLETE_OR_CROSS_SOURCE", original);
      continue;
    }
    const signature = (n: Normalized) =>
      sortObject({ ...n.attributes, invoiceLineId: null, sourceKey: null, paid: n.paid, status: n.status });
    if (new Set(group.map(signature)).size !== 1) {
      review("history", "HISTORY_INVOICE_CONFLICT", original);
      continue;
    }
    const row = {
      ...first.attributes,
      invoiceId: first.attributes.invoiceId as string,
      invoiceLineId: one(group.map((n) => n.attributes.invoiceLineId)),
      sourceKey: one(group.map((n) => n.attributes.sourceKey)),
      source: first.source === "legacy" ? ("Legacy" as const) : ("Pennylane" as const),
      paymentStatus: first.status === "paid" ? ("Paid" as const) : ("Unpaid" as const),
      datePaid: first.paid,
    };
    historicalInvoices.push(row);
    collapsedHistoryRows += group.length - 1;
  }
  const eventSignatures = (n: Normalized) =>
    sortObject({ ...n.attributes, invoiceId: null, invoiceLineId: null, sourceKey: null });
  for (const [eventId, group] of fgroups) {
    const original = group.map((n) => n.raw);
    if (blockedEvents.has(eventId) || new Set(group.map(eventSignatures)).size !== 1) {
      review("forecast", "EVENT_ATTRIBUTE_CONFLICT", original);
      continue;
    }
    const scenarios = new Map<string, Normalized[]>();
    for (const n of group)
      scenarios.set(n.scenario as string, [...(scenarios.get(n.scenario as string) ?? []), n]);
    const eventRows: Future[] = [];
    let conflict = false;
    for (const [scenario, lines] of scenarios) {
      const currencies = new Set(lines.map((n) => n.currency));
      const invoiceIds = new Set(lines.map((n) => n.attributes.invoiceId));
      const sourceDates = new Set(lines.map((n) => n.expected));
      if (currencies.size !== 1 || invoiceIds.size !== 1 || sourceDates.size !== 1) {
        conflict = true;
        break;
      }
      const lineGroups = new Map<string, Normalized[]>();
      for (const n of lines) {
        const key = n.attributes.invoiceLineId ?? n.attributes.sourceKey ?? "NO_LINE_ID";
        lineGroups.set(key, [...(lineGroups.get(key) ?? []), n]);
      }
      const unique: Normalized[] = [];
      for (const repeated of lineGroups.values()) {
        if (
          new Set(
            repeated.map((n) =>
              sortObject({
                attributes: { ...n.attributes, sourceKey: null },
                amount: n.amount,
                currency: n.currency,
                expected: n.expected,
              }),
            ),
          ).size !== 1
        ) {
          conflict = true;
          break;
        }
        unique.push(repeated[0]);
      }
      if (conflict) break;
      const total = unique.every((n) => n.amount !== null)
        ? unique.reduce((sum, n) => sum.plus(n.amount as string), ZERO).toFixed(2)
        : null;
      const first = lines[0];
      eventRows.push({
        ...first.attributes,
        invoiceLineId: one(unique.map((n) => n.attributes.invoiceLineId)),
        sourceKey: one(lines.map((n) => n.attributes.sourceKey)),
        eventId,
        scenario,
        source: "Forecast",
        paymentStatus: "Unpaid",
        currency: first.currency,
        baseAmountExVat: total,
        sourceExpectedPaymentDate: first.expected,
      });
    }
    if (conflict) {
      review("forecast", "FORECAST_LINE_CONFLICT", original);
      continue;
    }
    forecastEvents.push(...eventRows);
    collapsedForecastRows += group.length - eventRows.length;
  }
  historicalInvoices.sort((a, b) =>
    JSON.stringify([a.source, a.invoiceId]).localeCompare(JSON.stringify([b.source, b.invoiceId])),
  );
  forecastEvents.sort((a, b) =>
    JSON.stringify([a.eventId, a.scenario]).localeCompare(JSON.stringify([b.eventId, b.scenario])),
  );
  const snapshot = (stream: "history" | "forecast") => ({
    sourceSnapshotId: `content:${sources[stream].sha256}`,
    sourceSha256: sources[stream].sha256,
    extractedAt: context.extractedAt,
  });
  const request = PredictionRequestSchema.parse({
    contractVersion: CONTRACT_VERSION,
    runId: context.runId,
    closingDate: context.closingDate,
    modelVersion: context.modelVersion,
    rulesVersion: context.rulesVersion,
    featureVersion: context.featureVersion,
    snapshots: { history: snapshot("history"), forecast: snapshot("forecast") },
    historicalInvoices,
    forecastEvents,
  });
  const reviewedRows = reviews.reduce((n, issue) => n + issue.rows.length, 0);
  const excludedRows = excluded.reduce((n, issue) => n + issue.rows.length, 0);
  const received = sources.history.rows.length + sources.forecast.rows.length;
  const accounted =
    request.historicalInvoices.length +
    request.forecastEvents.length +
    collapsedHistoryRows +
    collapsedForecastRows +
    reviewedRows +
    excludedRows;
  if (accounted !== received) throw new Error("MAPPING_ACCOUNTING_MISMATCH");
  return {
    request,
    reviews,
    excluded,
    summaries: {
      history: summarizeSource(sources.history.rows),
      forecast: summarizeSource(sources.forecast.rows),
    },
    controls: {
      received,
      accounted,
      reviewedRows,
      excludedRows,
      historicalInvoices: historicalInvoices.length,
      forecastScenarioRows: forecastEvents.length,
      forecastEvents: new Set(forecastEvents.map((f) => f.eventId)).size,
      collapsedHistoryRows,
      collapsedForecastRows,
      publicationAuthorized: false as const,
      predictionsGenerated: false as const,
    },
  };
}

/** T03 : normalisation et grain facture pour la source PostgreSQL BIOS. */
export type DatabaseHistoryInvoice = {
  source: "Legacy" | "Pennylane";
  invoiceId: string;
  clientId: string;
  invoiceDate: string;
  datePaid: string | null;
  paymentStatus: "Paid" | "Unpaid";
  revenueCategory: string | null;
  lineCount: number;
};
export type DatabaseForecastEvent = {
  /** Nom du client tel que saisi (End customer), pour l'affichage. */
  clientLabel?: string;
  eventId: string;
  scenario: string;
  clientId: string;
  invoiceId: string | null;
  invoiceDate: string;
  revenueCategory: string | null;
  paymentTerms: string | null;
};
export const normalizePredictionClient = (value: string | null | undefined) => norm(value ?? "");
const databaseText = (value: unknown) => {
  const text = String(value ?? "").trim();
  return text || null;
};
const databaseDate = (value: unknown) => databaseText(value)?.slice(0, 10) ?? null;
const databaseIdentity = (row: RawRow) =>
  [
    row["End customer"],
    row["Short code"],
    row["Long code"],
    row.Project,
    row["Period start date"],
    row["Period end date"],
    row["Invoice date"],
    row["Due date"],
    row["Payment terms"],
  ]
    .map((value) => databaseText(value)?.toLocaleLowerCase("fr-FR") ?? "__MISSING__")
    .join("|");
export function dedupeDatabaseHistory(rows: RawRow[]): { rows: DatabaseHistoryInvoice[]; collapsed: number } {
  const invoices = new Map<string, DatabaseHistoryInvoice>();
  for (const row of rows) {
    const source = databaseText(row.Source);
    if (source !== "Legacy" && source !== "Pennylane") continue;
    const invoiceId = databaseText(row["Invoice ID"]);
    const invoiceDate = databaseDate(row["Invoice date"]);
    const clientId = normalizePredictionClient(databaseText(row["End customer"]));
    if (!invoiceId || !invoiceDate || !clientId) continue;
    const key = `${source}|${invoiceId}`;
    const current = invoices.get(key);
    if (current) {
      current.lineCount += 1;
      continue;
    }
    const datePaid = databaseDate(row["Date paid"]);
    invoices.set(key, {
      source,
      invoiceId,
      clientId,
      invoiceDate,
      datePaid,
      paymentStatus: databaseText(row["Payment status"])?.toLowerCase() === "paid" ? "Paid" : "Unpaid",
      revenueCategory: databaseText(row["Revenue category"]),
      lineCount: 1,
    });
  }
  return { rows: [...invoices.values()], collapsed: rows.length - invoices.size };
}
export function dedupeDatabaseForecast(rows: RawRow[]): { rows: DatabaseForecastEvent[]; collapsed: number } {
  const events = new Map<string, DatabaseForecastEvent>();
  for (const row of rows) {
    const source = databaseText(row.Source)?.toLowerCase();
    const paymentStatus = databaseText(row["Payment status"])?.toLowerCase();
    const scenario = databaseText(row.Scenario);
    const invoiceDate = databaseDate(row["Invoice date"]);
    const clientId = normalizePredictionClient(databaseText(row["End customer"]));
    if (
      source !== "forecast" ||
      !["unpaid", "false", "0"].includes(paymentStatus ?? "") ||
      !scenario ||
      !invoiceDate ||
      !clientId
    )
      continue;
    const eventId = `evt-v2:${databaseIdentity(row)}`;
    const pair = `${eventId}|${scenario.toLocaleLowerCase("fr-FR")}`;
    if (events.has(pair)) continue;
    events.set(pair, {
      eventId,
      scenario,
      clientId,
      clientLabel: databaseText(row["End customer"]) ?? clientId,
      invoiceId: databaseText(row["Invoice ID"]),
      invoiceDate,
      revenueCategory: databaseText(row["Revenue category"]),
      paymentTerms: databaseText(row["Payment terms"]),
    });
  }
  return { rows: [...events.values()], collapsed: rows.length - events.size };
}
export function databaseSourceCoverage(historyRows: RawRow[], forecastRows: RawRow[]) {
  const history = dedupeDatabaseHistory(historyRows),
    forecast = dedupeDatabaseForecast(forecastRows);
  return {
    historyRowsRead: historyRows.length,
    historyInvoices: history.rows.length,
    forecastRowsRead: forecastRows.length,
    forecastEvents: forecast.rows.length,
    historySources: [...new Set(history.rows.map((row) => row.source))].sort(),
    scenarios: [...new Set(forecast.rows.map((row) => row.scenario))].sort(),
    duplicateHistoryRowsCollapsed: history.collapsed,
    duplicateForecastRowsCollapsed: forecast.collapsed,
  };
}
