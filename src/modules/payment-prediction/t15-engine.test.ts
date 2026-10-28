import { expect, it } from "vitest";
import { ReconcileInputSchema, T15ProtocolSchema } from "./t15-contracts";
import { reconcileT15, threeConsecutiveClosures } from "./t15-engine";
import {
  SYNTHETIC_T15_PROTOCOL as protocol,
  syntheticT15History,
  syntheticT15Report,
} from "./t15-synthetic.test-support";

const asOf = "2027-03-31",
  freeze = "2026-09-30T13:00:00Z";
it("counts one event across scenarios and computes actual payment errors without changing the register", () => {
  const report = syntheticT15Report(),
    before = JSON.stringify(report);
  const out = reconcileT15(report, [syntheticT15History()], asOf, freeze, protocol, []);
  expect(out.rows).toHaveLength(1);
  expect(out.rows[0]).toMatchObject({
    status: "MATCHED_PAID",
    observedPaidDate: "2026-11-16",
    predictedDatePaymentExpected: "2026-11-14",
    signedErrorDays: -2,
    absoluteErrorDays: 2,
  });
  expect(out.summary).toMatchObject({
    events: 1,
    qualifiedPaid: 1,
    maeDays: 2,
    biasDays: -2,
    intervalCoverage: null,
    baselineComparison: null,
    reliabilityValidated: false,
    publicationAuthorized: false,
  });
  expect(JSON.stringify(report)).toBe(before);
});
it("does not turn an unmatched Forecast into an open actual invoice or censure", () => {
  const out = reconcileT15(syntheticT15Report(), [], asOf, freeze, protocol, []);
  expect(out.rows[0]).toMatchObject({
    status: "FORECAST_NOT_OBSERVED",
    censoredDays: null,
    observedPaidDate: null,
  });
  expect(out.summary).toMatchObject({ matchedOpen: 0, forecastNotObserved: 1, maeDays: null });
});
it("only censors a linked actual unpaid invoice", () => {
  const out = reconcileT15(
    syntheticT15Report(),
    [{ ...syntheticT15History(), paymentStatus: "Unpaid", datePaid: null }],
    asOf,
    freeze,
    protocol,
    [],
  );
  expect(out.rows[0].status).toBe("MATCHED_OPEN");
  expect(out.rows[0].censoredDays).toBeGreaterThan(120);
  expect(out.summary.maeDays).toBeNull();
});
it("distinguishes modified Forecast attributes without accepting them into the metrics", () => {
  const out = reconcileT15(
    syntheticT15Report(),
    [{ ...syntheticT15History(), invoiceDate: "2026-10-16" }],
    asOf,
    freeze,
    protocol,
    [],
  );
  expect(out.rows[0].status).toBe("FORECAST_MODIFIED");
  expect(out.summary.qualifiedPaid).toBe(0);
});
it("refuses ambiguous IDs across sources and mismatched clients", () => {
  const h = syntheticT15History();
  expect(
    reconcileT15(syntheticT15Report(), [h, { ...h, source: "Legacy" }], asOf, freeze, protocol, []).rows[0]
      .status,
  ).toBe("MATCH_REVIEW");
  expect(
    reconcileT15(syntheticT15Report(), [{ ...h, clientId: "SYNTHETIC-OTHER" }], asOf, freeze, protocol, [])
      .rows[0].observedPaidDate,
  ).toBeNull();
});
it("requires an existing invoice and reasoned explicit link, never a submitted paid date", () => {
  const report = syntheticT15Report();
  report.rows.forEach((r) => {
    r.invoiceId = null;
  });
  const h = syntheticT15History(),
    link = {
      eventId: report.rows[0].eventId,
      source: h.source,
      invoiceId: h.invoiceId,
      reason: "SYNTHETIC verified ID association",
    };
  expect(reconcileT15(report, [h], asOf, freeze, protocol, [link]).rows[0].matchMethod).toBe("HUMAN_ID_LINK");
  expect(reconcileT15(report, [], asOf, freeze, protocol, [link]).rows[0].status).toBe("MATCH_REVIEW");
  expect(
    ReconcileInputSchema.safeParse({
      requestId: "11111111-1111-4111-8111-111111111111",
      observationJobId: "11111111-1111-4111-8111-111111111111",
      links: [link],
      observedPaidDate: "2026-11-14",
      acknowledgeNoPublication: true,
    }).success,
  ).toBe(false);
});
it("translates a Forecast into its later Invoice using client and stable sourceKey", () => {
  const report = syntheticT15Report();
  report.rows.forEach((r) => {
    r.invoiceId = null;
    r.sourceKey = "FORECAST-2026-001";
  });
  const h = {
    ...syntheticT15History(),
    invoiceId: "REAL-INVOICE-2027-001",
    sourceKey: "FORECAST-2026-001",
    invoiceDate: "2026-10-16",
    datePaid: "2026-11-18",
  };
  const out = reconcileT15(report, [h], asOf, freeze, protocol, []);
  expect(out.rows[0]).toMatchObject({
    status: "MATCHED_PAID",
    matchMethod: "FORECAST_TO_INVOICE",
    matchedInvoiceId: "REAL-INVOICE-2027-001",
    observedPaidDate: "2026-11-18",
    reasonCodes: ["FORECAST_TRANSLATED_TO_INVOICE"],
  });
  expect(out.rows[0].metricEligible).toBe(true);
});
it("does not translate a Forecast when the stable key belongs to another client", () => {
  const report = syntheticT15Report();
  report.rows.forEach((r) => {
    r.invoiceId = null;
    r.sourceKey = "FORECAST-2026-002";
  });
  const h = {
    ...syntheticT15History(),
    invoiceId: "REAL-INVOICE-2027-002",
    sourceKey: "FORECAST-2026-002",
    clientId: "ANOTHER-CLIENT",
  };
  const out = reconcileT15(report, [h], asOf, freeze, protocol, []);
  expect(out.rows[0]).toMatchObject({ status: "FORECAST_NOT_OBSERVED", observedPaidDate: null });
});
it("excludes an actual invoice assigned to two events", () => {
  const report = syntheticT15Report();
  report.rows.push({ ...report.rows[0], eventId: "SYNTHETIC-SECOND" });
  const out = reconcileT15(report, [syntheticT15History()], asOf, freeze, protocol, []);
  expect(out.rows.every((r) => r.status === "MATCH_REVIEW" && !r.metricEligible)).toBe(true);
});
it("does not count a future event as mature merely because the closure is old", () => {
  const report = syntheticT15Report();
  report.rows.forEach((r) => {
    r.invoiceDate = "2028-01-15";
  });
  const out = reconcileT15(report, [], asOf, freeze, protocol, []);
  expect(out.summary.matureEvents).toBe(0);
  expect(out.summary.blockers).toContain("T15_EVENTS_IMMATURE");
});
it("excludes outcomes already known at the time of a late freeze", () => {
  const out = reconcileT15(
    syntheticT15Report(),
    [syntheticT15History()],
    asOf,
    "2026-11-20T13:00:00Z",
    protocol,
    [],
  );
  expect(out.rows[0].status).toBe("PAYMENT_BEFORE_FREEZE");
  expect(out.summary.qualifiedPaid).toBe(0);
});
it("requires explicit approved metric limits and never relaxes them", () => {
  const out = reconcileT15(
    syntheticT15Report(),
    [syntheticT15History()],
    asOf,
    freeze,
    { ...protocol, maxMaeDays: null },
    [],
  );
  expect(out.summary.blockers).toContain("T15_METRIC_THRESHOLDS_NOT_APPROVED");
  expect(T15ProtocolSchema.safeParse({ ...protocol, maturityDays: 30 }).success).toBe(false);
});
it.each([
  [["2026-10-31", "2026-11-30", "2026-12-31"], true],
  [["2026-10-31", "2026-10-31", "2026-11-30"], false],
  [["2026-08-31", "2026-10-31", "2026-12-31"], false],
])("requires three distinct consecutive months %j", (dates, expected) =>
  expect(threeConsecutiveClosures(dates as string[])).toBe(expected));
