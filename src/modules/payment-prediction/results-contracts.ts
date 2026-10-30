/** INT07 browser-safe read models. They contain no paid-date label or source archive. */
import { z } from "zod";
import { aliasTable, ORDER, SCENARIO_ALIASES, scenarioFor } from "@/modules/billing/engine/scenarios";
import { ResponseShape } from "./contracts";

const aliases = aliasTable([
  ...SCENARIO_ALIASES,
  ["Board Forecast", "BC"],
  ["BoardForecast", "BC"],
  ["BaseCase", "BC"],
  ["Sales Funnels", "SF"],
  ["SalesFunnels", "SF"],
]);
/** Scénarios de la base de facturation (BC, SF, MC, WC), désormais source du prévisionnel. */
export const RESULT_SCENARIOS = ORDER;
export type ResultScenario = (typeof ORDER)[number];
export function resultScenarioGroup(value: string): ResultScenario | null {
  const code = scenarioFor(value, aliases);
  return (ORDER as readonly string[]).includes(code ?? "") ? (code as ResultScenario) : null;
}
export const ResultFiltersSchema = z.strictObject({
  scenario: z.enum(["ALL", ...ORDER]).default("ALL"),
  q: z
    .string()
    .trim()
    .max(120)
    .refine((value) => ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
    .default(""),
  status: z.enum(["ALL", "ESTIMATED", "REVIEW", "UNAVAILABLE", "OUT_OF_SCOPE"]).default("ALL"),
  method: z.enum(["ALL", "CLIENT_MEDIAN", "COX", "RSF", "APPROVED_FALLBACK"]).default("ALL"),
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]).default(25),
});
export type ResultFilters = z.infer<typeof ResultFiltersSchema>;
export const DEFAULT_RESULT_FILTERS: ResultFilters = ResultFiltersSchema.parse({});
export function resultFilterParams(value: ResultFilters): URLSearchParams {
  return new URLSearchParams(
    Object.entries(ResultFiltersSchema.parse(value)).map(([k, v]) => [k, String(v)]),
  );
}
export function parseResultParams(params: URLSearchParams): ResultFilters {
  const values: Record<string, unknown> = {};
  for (const [key, value] of params) {
    if (key in values) throw new Error("DUPLICATE_FILTER");
    values[key] = key === "page" || key === "pageSize" ? Number(value) : value;
  }
  return ResultFiltersSchema.parse(values);
}
const text = z.string().max(512).nullable();
const money = z
  .string()
  .regex(/^-?(0|[1-9][0-9]*)\.[0-9]{2}$/)
  .nullable();
export const ResultViewRowSchema = ResponseShape.shape.rows.element
  .omit({ runId: true, modelVersion: true, rulesVersion: true })
  .extend({
    customer: text,
    project: text,
    shortCode: text,
    longCode: text,
    revenueCategory: text,
    revenueSubCategory: text,
    sourceKey: text,
    invoiceDate: z.iso.date(),
    invoiceLineId: text.optional(),
    dueDate: z.iso.date().nullable(),
    paymentTerms: text,
    periodStartDate: z.iso.date().nullable(),
    periodEndDate: z.iso.date().nullable(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable(),
    baseAmountExVat: money,
    scenarioGroup: z.enum(ORDER).nullable(),
  });
export type ResultViewRow = z.infer<typeof ResultViewRowSchema>;
export const ResultsPageSchema = z
  .strictObject({
    viewVersion: z.literal("payment-prediction-results/1"),
    jobId: z.uuid(),
    runId: z.uuid(),
    closingDate: z.iso.date(),
    modelVersion: z.string().min(1),
    rulesVersion: z.string().min(1),
    featureVersion: z.string().min(1),
    publicationAuthorized: z.literal(false),
    filters: ResultFiltersSchema,
    pagination: z.strictObject({
      page: z.number().int().positive(),
      pageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]),
      totalRows: z.number().int().nonnegative(),
      totalPages: z.number().int().nonnegative(),
    }),
    summary: z.strictObject({
      totalRows: z.number().int().nonnegative(),
      events: z.number().int().nonnegative(),
      estimated: z.number().int().nonnegative(),
      review: z.number().int().nonnegative(),
      unavailable: z.number().int().nonnegative(),
      outOfScope: z.number().int().nonnegative(),
      clientsCovered: z.number().int().nonnegative().optional().default(0),
      methodDistribution: z
        .array(z.strictObject({ method: z.string().min(1), events: z.number().int().nonnegative() }))
        .optional()
        .default([]),
      globalMedianDelayDays: z.number().finite().nonnegative().nullable().optional().default(null),
      monthlyReceipts: z
        .array(
          z.strictObject({
            month: z.string().regex(/^\d{4}-\d{2}$/),
            scenario: z.string(),
            currency: z.string().nullable(),
            rows: z.number().int().nonnegative(),
            amountExVat: money,
          }),
        )
        .optional()
        .default([]),
      amounts: z.array(
        z.strictObject({
          scenario: z.string(),
          currency: z.string().nullable(),
          knownRows: z.number().int().nonnegative(),
          missingRows: z.number().int().nonnegative(),
          amountExVat: money,
        }),
      ),
    }),
    scenarios: z.array(z.string()),
    rows: z.array(ResultViewRowSchema).max(100),
  })
  .superRefine((value, ctx) => {
    if (
      value.rows.length > value.pagination.pageSize ||
      value.pagination.totalRows > value.summary.totalRows ||
      value.pagination.totalPages !== Math.ceil(value.pagination.totalRows / value.pagination.pageSize)
    )
      ctx.addIssue({ code: "custom", message: "PAGINATION_INCONSISTENT" });
    const expectedRows = Math.min(
      value.pagination.pageSize,
      Math.max(0, value.pagination.totalRows - (value.pagination.page - 1) * value.pagination.pageSize),
    );
    if (
      value.rows.length !== expectedRows ||
      value.pagination.page > Math.max(1, value.pagination.totalPages) ||
      value.pagination.pageSize !== value.filters.pageSize ||
      value.summary.events > value.pagination.totalRows ||
      value.summary.estimated +
        value.summary.review +
        value.summary.unavailable +
        value.summary.outOfScope !==
        value.summary.events
    )
      ctx.addIssue({ code: "custom", message: "SUMMARY_INCONSISTENT" });
    const amountKeys = new Set<string>();
    let amountRows = 0;
    for (const group of value.summary.amounts) {
      const key = JSON.stringify([group.scenario, group.currency]);
      if (amountKeys.has(key) || (group.knownRows === 0) !== (group.amountExVat === null))
        ctx.addIssue({ code: "custom", message: "AMOUNT_GROUP_INCONSISTENT" });
      amountKeys.add(key);
      amountRows += group.knownRows + group.missingRows;
    }
    if (amountRows !== value.pagination.totalRows)
      ctx.addIssue({ code: "custom", message: "AMOUNT_ROWS_INCONSISTENT" });
    const pairs = new Set<string>();
    const events = new Map<string, string>();
    for (const row of value.rows) {
      if (
        (value.filters.scenario !== "ALL" && value.filters.scenario !== row.scenarioGroup) ||
        (value.filters.method !== "ALL" && value.filters.method !== row.method) ||
        (value.filters.status !== "ALL" && value.filters.status !== row.status)
      )
        ctx.addIssue({ code: "custom", message: "FILTERED_ROW_INCONSISTENT" });
      if (
        row.status === "ESTIMATED" &&
        (row.predictedDatePaymentExpected === null || row.predictedDelayDays === null || row.method === null)
      )
        ctx.addIssue({ code: "custom", message: "ESTIMATE_INCOMPLETE" });
      if (
        row.predictedDatePaymentExpected !== null &&
        (row.predictedDatePaymentExpected <= value.closingDate ||
          row.predictedDatePaymentExpected < row.invoiceDate)
      )
        ctx.addIssue({ code: "custom", message: "ESTIMATE_DATE_INVALID" });
      if (row.invoiceDate <= value.closingDate)
        ctx.addIssue({ code: "custom", message: "FORECAST_NOT_FUTURE" });
      if (row.status !== "ESTIMATED" && !row.reasonCodes.length)
        ctx.addIssue({ code: "custom", message: "REASON_REQUIRED" });
      if (
        row.interval &&
        (row.predictedDatePaymentExpected === null ||
          row.interval.lower > row.interval.upper ||
          row.interval.lower > row.predictedDatePaymentExpected ||
          row.interval.upper < row.predictedDatePaymentExpected)
      )
        ctx.addIssue({ code: "custom", message: "INTERVAL_INVALID" });
      const key = JSON.stringify([row.eventId, row.scenario]);
      if (pairs.has(key)) ctx.addIssue({ code: "custom", message: "DUPLICATE_RESULT" });
      pairs.add(key);
      const estimate = JSON.stringify([
        row.predictedDatePaymentExpected,
        row.predictedDelayDays,
        row.method,
        row.status,
      ]);
      if (events.has(row.eventId) && events.get(row.eventId) !== estimate)
        ctx.addIssue({ code: "custom", message: "SCENARIO_ESTIMATE_CONFLICT" });
      events.set(row.eventId, estimate);
      if (row.scenarioGroup !== resultScenarioGroup(row.scenario))
        ctx.addIssue({ code: "custom", message: "SCENARIO_LABEL_CONFLICT" });
      if (
        row.status !== "ESTIMATED" &&
        (row.predictedDatePaymentExpected !== null ||
          row.predictedDelayDays !== null ||
          row.method !== null ||
          row.confidence !== null ||
          row.interval !== null)
      )
        ctx.addIssue({ code: "custom", message: "NON_ESTIMATE_HAS_PREDICTION" });
    }
  });
export type ResultsPage = z.infer<typeof ResultsPageSchema>;
