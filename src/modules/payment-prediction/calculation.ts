import { diffDays, isIsoDate } from "@/lib/core/dates";
import { norm } from "@/lib/core/text";
import { coxFeatures, predictCox } from "./cox-serving";
import type { DatabaseForecastEvent, DatabaseHistoryInvoice } from "./source-mapper";

export const PAYMENT_DELAY_RULES = {
  minClientPayments: 5,
  minCategoryPayments: 5,
  /** Évolution : au moins trois paiements dans les 365 jours précédant l'arrêté. */
  minRecentPaymentsForEvolution: 3,
  evolutionThresholdDays: 7,
  intervalLevel: 0.5,
} as const;

export type PaymentDelayMethod = "CLIENT_MEDIAN" | "COX" | "CATEGORY_MEDIAN" | "GLOBAL_MEDIAN";

export type PaymentDelayInterval = {
  lowerDays: number;
  upperDays: number;
  level: typeof PAYMENT_DELAY_RULES.intervalLevel;
};

export type PaymentDelayPrediction = {
  eventId: string;
  scenario: string;
  invoiceId: string | null;
  clientId: string;
  clientLabel: string;
  revenueCategory: string | null;
  delayDays: number;
  interval: PaymentDelayInterval;
  method: PaymentDelayMethod;
  paymentCount: number;
  confidence: "high" | "low";
  reason: string | null;
};

export type PaymentDelayCalculation = {
  closingDate: string;
  predictions: PaymentDelayPrediction[];
};

export type PaymentDelayDistribution = {
  delayDays: number;
  lowerDays: number;
  upperDays: number;
  paymentCount: number;
};

export type PaymentDelayReference = {
  global: PaymentDelayDistribution | null;
  byClient: Record<string, PaymentDelayDistribution>;
  byCategory: Record<string, PaymentDelayDistribution>;
};

export type EligibleInvoice = {
  clientId: string;
  invoiceId: string;
  invoiceDate: string;
  datePaid: string;
  delayDays: number;
  revenueCategory: string | null;
};

type HistoryInput = {
  closingDate: string;
  historicalInvoices: readonly DatabaseHistoryInvoice[];
};

function uniquePaidInvoices({ closingDate, historicalInvoices }: HistoryInput): EligibleInvoice[] {
  const grouped = new Map<string, DatabaseHistoryInvoice[]>();
  for (const invoice of historicalInvoices) {
    const clientId = norm(invoice.clientId);
    const invoiceId = invoice.invoiceId.trim();
    if (!clientId || !invoiceId) continue;
    const key = JSON.stringify([invoice.source, invoiceId]);
    grouped.set(key, [...(grouped.get(key) ?? []), invoice]);
  }

  const eligible: EligibleInvoice[] = [];
  for (const group of grouped.values()) {
    const first = group[0];
    const clientId = norm(first.clientId);
    const invoiceId = first.invoiceId.trim();
    const signature = (invoice: DatabaseHistoryInvoice) =>
      JSON.stringify([norm(invoice.clientId), invoice.invoiceDate, invoice.datePaid, invoice.paymentStatus]);
    if (new Set(group.map(signature)).size !== 1) continue;
    if (first.source !== "Legacy" && first.source !== "Pennylane") continue;
    if (first.paymentStatus !== "Paid" || !isIsoDate(first.invoiceDate) || !isIsoDate(first.datePaid))
      continue;
    if (first.invoiceDate > closingDate || first.datePaid > closingDate || first.datePaid < first.invoiceDate)
      continue;

    const categories = new Set(group.map((invoice) => norm(invoice.revenueCategory)).filter(Boolean));
    const revenueCategory = categories.size === 1 ? [...categories][0] : null;
    eligible.push({
      clientId,
      invoiceId,
      invoiceDate: first.invoiceDate,
      datePaid: first.datePaid,
      delayDays: diffDays(first.invoiceDate, first.datePaid),
      revenueCategory,
    });
  }
  return eligible;
}

/** NumPy-compatible `quantile(method="linear")`: interpolate at (n - 1) * p. */
function quantile(values: readonly number[], probability: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const fraction = position - lowerIndex;
  const lower = sorted[lowerIndex];
  const upper = sorted[Math.min(lowerIndex + 1, sorted.length - 1)];
  return lower + (upper - lower) * fraction;
}

function summarize(values: readonly number[]) {
  const lowerQuantile = (1 - PAYMENT_DELAY_RULES.intervalLevel) / 2;
  const upperQuantile = (1 + PAYMENT_DELAY_RULES.intervalLevel) / 2;
  return {
    delayDays: quantile(values, 0.5),
    interval: {
      lowerDays: quantile(values, lowerQuantile),
      upperDays: quantile(values, upperQuantile),
      level: PAYMENT_DELAY_RULES.intervalLevel,
    } satisfies PaymentDelayInterval,
  };
}

function distribution(values: readonly number[]): PaymentDelayDistribution {
  const summary = summarize(values);
  return {
    delayDays: summary.delayDays,
    lowerDays: summary.interval.lowerDays,
    upperDays: summary.interval.upperDays,
    paymentCount: values.length,
  };
}

/** Référentiel partagé par billing, cut-off et la prédiction à la demande. */
export function buildPaymentDelayReference(input: HistoryInput): PaymentDelayReference {
  if (!isIsoDate(input.closingDate)) throw new Error("La date d'arrêté est invalide.");
  return referenceFromInvoices(uniquePaidInvoices(input));
}

function referenceFromInvoices(invoices: readonly EligibleInvoice[]): PaymentDelayReference {
  const globalValues = invoices.map((invoice) => invoice.delayDays);
  const byClientValues = new Map<string, number[]>();
  const byCategoryValues = new Map<string, number[]>();
  for (const invoice of invoices) {
    byClientValues.set(invoice.clientId, [
      ...(byClientValues.get(invoice.clientId) ?? []),
      invoice.delayDays,
    ]);
    if (invoice.revenueCategory) {
      byCategoryValues.set(invoice.revenueCategory, [
        ...(byCategoryValues.get(invoice.revenueCategory) ?? []),
        invoice.delayDays,
      ]);
    }
  }

  return {
    global: globalValues.length ? distribution(globalValues) : null,
    byClient: Object.fromEntries([...byClientValues].map(([key, values]) => [key, distribution(values)])),
    byCategory: Object.fromEntries([...byCategoryValues].map(([key, values]) => [key, distribution(values)])),
  };
}

export function calculatePaymentDelays({
  closingDate,
  historicalInvoices,
  forecastEvents,
}: {
  closingDate: string;
  historicalInvoices: readonly DatabaseHistoryInvoice[];
  forecastEvents: readonly DatabaseForecastEvent[];
}): PaymentDelayCalculation {
  if (!isIsoDate(closingDate)) throw new Error("La date d'arrêté est invalide.");

  const forecasts = forecastEvents.filter(
    (event) => isIsoDate(event.invoiceDate) && event.invoiceDate > closingDate && norm(event.clientId),
  );
  if (forecasts.length === 0) return { closingDate, predictions: [] };

  const paidInvoices = uniquePaidInvoices({ closingDate, historicalInvoices });
  const reference = referenceFromInvoices(paidInvoices);
  const globalDistribution = reference.global;
  if (!globalDistribution) throw new Error("Aucun paiement historique qualifié à la date d'arrêté.");

  const predictions = forecasts.map((event) => {
    const clientId = norm(event.clientId);
    const category = norm(event.revenueCategory);
    const client = reference.byClient[clientId];
    const categoryDistribution = category ? reference.byCategory[category] : undefined;
    let method: PaymentDelayMethod;
    let estimate: PaymentDelayDistribution;
    let confidence: PaymentDelayPrediction["confidence"];
    let reason: string | null;

    const coxProfile = coxFeatures(paidInvoices, clientId, category || null, event.invoiceDate, closingDate);
    const coxEligible =
      (client?.paymentCount ?? 0) < PAYMENT_DELAY_RULES.minClientPayments &&
      coxProfile.client_recent_n_observed >= PAYMENT_DELAY_RULES.minRecentPaymentsForEvolution &&
      Math.abs(coxProfile.client_prior_delay_trend) >= PAYMENT_DELAY_RULES.evolutionThresholdDays;
    const cox = coxEligible ? predictCox(coxProfile) : null;
    if (cox) {
      method = "COX";
      estimate = {
        delayDays: cox.delayDays,
        lowerDays: cox.lowerDays,
        upperDays: cox.upperDays,
        paymentCount: client?.paymentCount ?? 0,
      };
      confidence = "low";
      reason = "Comportement client en évolution ; estimation Cox.";
    } else if (client && client.paymentCount >= PAYMENT_DELAY_RULES.minClientPayments) {
      method = "CLIENT_MEDIAN";
      estimate = client;
      confidence = "high";
      reason = null;
    } else if (
      categoryDistribution &&
      categoryDistribution.paymentCount >= PAYMENT_DELAY_RULES.minCategoryPayments
    ) {
      method = "CATEGORY_MEDIAN";
      estimate = categoryDistribution;
      confidence = "low";
      reason = "Moins de cinq paiements client ; repli sur la catégorie de revenu.";
    } else {
      method = "GLOBAL_MEDIAN";
      estimate = globalDistribution;
      confidence = "low";
      reason = category
        ? "Moins de cinq paiements client et catégorie insuffisante ; repli global."
        : "Catégorie de revenu absente ; repli global.";
    }

    return {
      eventId: event.eventId,
      scenario: event.scenario,
      invoiceId: event.invoiceId,
      clientId,
      clientLabel: event.clientLabel?.trim() || clientId,
      revenueCategory: event.revenueCategory,
      delayDays: estimate.delayDays,
      interval: {
        lowerDays: estimate.lowerDays,
        upperDays: estimate.upperDays,
        level: PAYMENT_DELAY_RULES.intervalLevel,
      },
      method,
      paymentCount: client?.paymentCount ?? 0,
      confidence,
      reason,
    };
  });

  return { closingDate, predictions };
}
