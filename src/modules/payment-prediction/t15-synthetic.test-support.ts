/** SYNTHETIC ONLY: no business protocol, prediction or payment is fabricated for live use. */
import type { PredictionRequest } from "./contracts";
import type { CollectedReport } from "./review";
import type { T15Protocol } from "./t15-contracts";
import { syntheticResults } from "./ui/results-synthetic.test-support";
export const SYNTHETIC_T15_PROTOCOL: T15Protocol = {
  version: "SYNTHETIC-T15",
  approvalReference: "SYNTHETIC-TEST-NOT-AN-APPROVAL",
  requiredClosures: 3,
  maturityDays: 120,
  horizonsDays: [30, 60, 120],
  minObservedPayments: 1,
  minObservedClients: 1,
  minPredictionCoverage: 0.5,
  minMatureFraction: 1,
  maxReviewFraction: 0,
  maxMaeDays: 10,
  maxAbsoluteBiasDays: 10,
};
export function syntheticT15Report(): CollectedReport {
  const p = syntheticResults();
  const rows = p.rows.slice(0, 2).map((r) => ({ ...r, invoiceId: "SYNTHETIC-INVOICE" }));
  return { page: p, rows };
}
export function syntheticT15History(): PredictionRequest["historicalInvoices"][number] {
  const r = syntheticT15Report().rows[0];
  return {
    clientId: r.clientId,
    invoiceId: "SYNTHETIC-INVOICE",
    invoiceLineId: null,
    sourceKey: null,
    invoiceDate: r.invoiceDate,
    billableCustomer: r.customer,
    shortCode: r.shortCode,
    periodStartDate: null,
    periodEndDate: null,
    project: r.project,
    longCode: r.longCode,
    revenueCategory: r.revenueCategory,
    revenueSubCategory: r.revenueSubCategory,
    dueDate: null,
    paymentTerms: null,
    source: "Pennylane",
    paymentStatus: "Paid",
    datePaid: "2026-11-16",
  };
}
