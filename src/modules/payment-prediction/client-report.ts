import { z } from "zod";
import { norm } from "@/lib/core/text";
import type { PaymentDelayPrediction } from "./calculation";

export type ClientEstimateRow = {
  clientId: string;
  clientLabel: string;
  category: string | null;
  delayDays: number;
  lowerDays: number;
  upperDays: number;
  method: PaymentDelayPrediction["method"];
  paymentCount: number;
  reason: string | null;
  eventCount: number;
};

export type PaymentDelayReport = {
  rows: ClientEstimateRow[];
  summary: {
    clientsCovered: number;
    uniqueEvents: number;
    globalMedianDelayDays: number | null;
    methodCounts: Record<PaymentDelayPrediction["method"], number>;
  };
};

const methodSchema = z.enum(["CLIENT_MEDIAN", "COX", "CATEGORY_MEDIAN", "GLOBAL_MEDIAN"]);
export const PaymentDelayClientReportSchema = z.object({
  closingDate: z.iso.date(),
  rows: z.array(
    z.strictObject({
      clientId: z.string().min(1),
      clientLabel: z.string().min(1),
      category: z.string().nullable(),
      delayDays: z.number().finite().nonnegative(),
      lowerDays: z.number().finite().nonnegative(),
      upperDays: z.number().finite().nonnegative(),
      method: methodSchema,
      paymentCount: z.number().int().nonnegative(),
      reason: z.string().nullable(),
      eventCount: z.number().int().positive(),
    }),
  ),
  summary: z.strictObject({
    clientsCovered: z.number().int().nonnegative(),
    uniqueEvents: z.number().int().nonnegative(),
    globalMedianDelayDays: z.number().finite().nonnegative().nullable(),
    methodCounts: z.strictObject({
      CLIENT_MEDIAN: z.number().int().nonnegative(),
      COX: z.number().int().nonnegative(),
      CATEGORY_MEDIAN: z.number().int().nonnegative(),
      GLOBAL_MEDIAN: z.number().int().nonnegative(),
    }),
  }),
  publicationAuthorized: z.literal(false),
});

export type PaymentDelayClientReport = z.infer<typeof PaymentDelayClientReportSchema>;

const signature = (prediction: PaymentDelayPrediction) =>
  JSON.stringify([
    prediction.clientId,
    norm(prediction.revenueCategory),
    prediction.delayDays,
    prediction.interval.lowerDays,
    prediction.interval.upperDays,
    prediction.interval.level,
    prediction.method,
    prediction.paymentCount,
    prediction.confidence,
    prediction.reason,
  ]);

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

export function buildPaymentDelayReport(predictions: readonly PaymentDelayPrediction[]): PaymentDelayReport {
  const events = new Map<string, PaymentDelayPrediction>();
  for (const prediction of predictions) {
    const existing = events.get(prediction.eventId);
    if (existing && signature(existing) !== signature(prediction))
      throw new Error("Les scénarios d'un même événement ont des estimations différentes.");
    if (!existing) events.set(prediction.eventId, prediction);
  }

  // Une ligne par client, catégorie et méthode. Les médianes et le repli sont identiques pour toutes
  // les factures d'un groupe ; Cox dépend de la date de la facture, on en rapporte alors la médiane.
  const grouped = new Map<string, PaymentDelayPrediction[]>();
  for (const prediction of events.values()) {
    const key = JSON.stringify([prediction.clientId, norm(prediction.revenueCategory), prediction.method]);
    grouped.set(key, [...(grouped.get(key) ?? []), prediction]);
  }
  const groups = new Map<string, ClientEstimateRow>();
  for (const [key, members] of grouped) {
    const first = members[0];
    if (first.method !== "COX" && members.some((member) => signature(member) !== signature(first)))
      throw new Error("Les estimations d'un même client et d'une même catégorie sont incohérentes.");
    groups.set(key, {
      clientId: first.clientId,
      clientLabel: first.clientLabel,
      category: first.revenueCategory,
      delayDays: first.method === "COX" ? (median(members.map((m) => m.delayDays)) ?? 0) : first.delayDays,
      lowerDays:
        first.method === "COX"
          ? (median(members.map((m) => m.interval.lowerDays)) ?? 0)
          : first.interval.lowerDays,
      upperDays:
        first.method === "COX"
          ? (median(members.map((m) => m.interval.upperDays)) ?? 0)
          : first.interval.upperDays,
      method: first.method,
      paymentCount: first.paymentCount,
      reason: first.reason,
      eventCount: members.length,
    });
  }

  const rows = [...groups.values()].sort(
    (a, b) =>
      a.clientLabel.localeCompare(b.clientLabel, "fr") ||
      (a.category ?? "").localeCompare(b.category ?? "", "fr"),
  );
  const methodCounts = {
    CLIENT_MEDIAN: 0,
    COX: 0,
    CATEGORY_MEDIAN: 0,
    GLOBAL_MEDIAN: 0,
  };
  for (const row of rows) methodCounts[row.method] += 1;

  return {
    rows,
    summary: {
      clientsCovered: new Set(rows.map((row) => row.clientId)).size,
      uniqueEvents: events.size,
      globalMedianDelayDays: median([...events.values()].map((prediction) => prediction.delayDays)),
      methodCounts,
    },
  };
}
