"use client";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { SectionTitle } from "@/components/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { DEFAULT_RESULT_FILTERS, type ResultFilters, ResultFiltersSchema } from "../results-contracts";
import { errorMessageKey } from "./errors";
import type { UiJob } from "./model";
import { ResultsFilters } from "./results-filters";
import { EMPTY_RESULTS, ResultsReader } from "./results-reader";
import { ResultsTable } from "./results-table";
import { ReviewExportPanel } from "./review-export-panel";
export function ResultsWorkspace({
  job,
  canRead,
  canReview = false,
}: {
  job: UiJob | null;
  canRead: boolean;
  canReview?: boolean;
}) {
  const t = useTranslations("prediction.results");
  const errorT = useTranslations("prediction.errors");
  const f = useFormat();
  const id = useId();
  const [filters, setFilters] = useState<ResultFilters>({ ...DEFAULT_RESULT_FILTERS });
  const [state, setState] = useState(EMPTY_RESULTS);
  const [reload, setReload] = useState(0);
  const lastReload = useRef(0);
  const jobId = job?.runId;
  const canonicalId = job?.preparedRunId ?? jobId;
  const ready = job?.state === "COMPLETED";
  const previousJobId = useRef(jobId);
  useEffect(() => {
    if (previousJobId.current !== jobId) {
      previousJobId.current = jobId;
      setFilters((value) => (value.page === 1 ? value : { ...value, page: 1 }));
    }
  }, [jobId]);
  useEffect(() => {
    const reader = new ResultsReader();
    const unsubscribe = reader.subscribe(setState);
    const immediate = lastReload.current !== reload;
    lastReload.current = reload;
    if (ready && canRead && jobId && canonicalId) reader.load(jobId, canonicalId, filters, immediate);
    return () => {
      unsubscribe();
      reader.dispose();
    };
  }, [filters, ready, canRead, jobId, canonicalId, reload]);
  const received = state.data;
  const data =
    ready &&
    canRead &&
    received &&
    received.runId === canonicalId &&
    received.jobId === jobId &&
    JSON.stringify(received.filters) === JSON.stringify(ResultFiltersSchema.parse(filters))
      ? received
      : null;
  return (
    <section className="glass @container min-w-0 space-y-5 p-4 md:p-6" aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionTitle>
          <span id={`${id}-title`}>{t("title")}</span>
        </SectionTitle>
        <Badge variant="warning">{t("notPublished")}</Badge>
      </div>
      <ResultsFilters value={filters} onChange={setFilters} disabled={!canRead} />
      {!ready && (
        <p className="rounded-md border border-dashed border-border p-5 text-sm text-muted-foreground">
          {t("waiting")}
        </p>
      )}
      {ready && state.loading && (
        <p role="alert" className="text-sm text-muted-foreground">
          {t("loading")}
        </p>
      )}
      {ready && state.error && (
        <Alert variant="destructive">
          <AlertTitle>{errorT(errorMessageKey(state.error))}</AlertTitle>
          <AlertDescription>
            <code className="break-all text-xs">{state.error}</code>
          </AlertDescription>
        </Alert>
      )}
      {data && (
        <>
          <p className="figure break-all text-xs text-muted-foreground">{t("run", { id: data.jobId })}</p>
          <dl className="grid grid-cols-2 gap-3 @min-[800px]:grid-cols-5">
            {(["events", "estimated", "review", "unavailable", "outOfScope"] as const).map((key) => (
              <div className="rounded-lg border border-border bg-secondary p-3" key={key}>
                <dt className="text-xs text-muted-foreground">{t(`counts.${key}`)}</dt>
                <dd className="figure mt-1 text-xl font-semibold text-ink">
                  {f.number(data.summary[key], 0)}
                </dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-3 @min-[800px]:grid-cols-3">
            <div className="rounded-lg border border-border bg-secondary p-3">
              <dt className="text-xs text-muted-foreground">{t("kpis.clientsCovered")}</dt>
              <dd className="figure mt-1 text-xl font-semibold text-ink">
                {f.number(data.summary.clientsCovered, 0)}
              </dd>
            </div>
            <div className="rounded-lg border border-border bg-secondary p-3">
              <dt className="text-xs text-muted-foreground">{t("kpis.globalMedian")}</dt>
              <dd className="figure mt-1 text-xl font-semibold text-ink">
                {data.summary.globalMedianDelayDays === null
                  ? t("notProvided")
                  : t("days", { value: f.number(data.summary.globalMedianDelayDays, 1) })}
              </dd>
            </div>
            <div className="rounded-lg border border-border bg-secondary p-3">
              <dt className="text-xs text-muted-foreground">{t("kpis.methods")}</dt>
              <dd className="mt-1 text-sm text-ink">
                {data.summary.methodDistribution.length
                  ? data.summary.methodDistribution
                      .map(
                        (item) =>
                          `${t(`methods.${item.method}`, { defaultValue: item.method })}: ${f.number(item.events, 0)}`,
                      )
                      .join(" · ")
                  : t("notProvided")}
              </dd>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("countsHint", { rows: data.pagination.totalRows, all: data.summary.totalRows })}
          </p>
          <ResultsTable data={data} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {data.pagination.totalPages
                ? t("page", {
                    page: data.pagination.page,
                    pages: data.pagination.totalPages,
                    rows: data.pagination.totalRows,
                  })
                : t("empty")}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={data.pagination.page <= 1 || state.loading}
                onClick={() => setFilters((value) => ({ ...value, page: data.pagination.page - 1 }))}
              >
                {t("previous")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={data.pagination.page >= data.pagination.totalPages || state.loading}
                onClick={() => setFilters((value) => ({ ...value, page: data.pagination.page + 1 }))}
              >
                {t("next")}
              </Button>
            </div>
          </div>
          <details className="rounded-lg border border-border p-3 text-sm">
            <summary className="cursor-pointer font-medium">{t("amountsTitle")}</summary>
            <p className="my-3 text-xs text-muted-foreground">{t("amountsHint")}</p>
            <dl className="grid gap-3 sm:grid-cols-2">
              {data.summary.amounts.map((group) => (
                <div
                  key={JSON.stringify([group.scenario, group.currency])}
                  className="rounded-md bg-secondary p-3"
                >
                  <dt className="text-xs text-muted-foreground">
                    {group.scenario} · {group.currency ?? t("unknownCurrency")}
                  </dt>
                  <dd className="figure mt-1 font-semibold">
                    {group.amountExVat === null ? t("notProvided") : f.number(group.amountExVat, 2)}
                  </dd>
                  <dd className="mt-1 text-xs text-muted-foreground">
                    {t("missingAmounts", { count: group.missingRows })}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
          <details className="rounded-lg border border-border p-3 text-sm">
            <summary className="cursor-pointer font-medium">{t("monthlyTitle")}</summary>
            <p className="my-3 text-xs text-muted-foreground">{t("monthlyHint")}</p>
            {data.summary.monthlyReceipts.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="p-2">{t("month")}</th>
                      <th className="p-2">{t("scenario")}</th>
                      <th className="p-2">{t("currency")}</th>
                      <th className="p-2 text-right">{t("rows")}</th>
                      <th className="p-2 text-right">{t("amount")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.summary.monthlyReceipts.map((group) => (
                      <tr key={JSON.stringify(group)} className="border-b border-border/60">
                        <td className="p-2 figure">{group.month}</td>
                        <td className="p-2">{group.scenario}</td>
                        <td className="p-2">{group.currency ?? t("unknownCurrency")}</td>
                        <td className="p-2 text-right figure">{f.number(group.rows, 0)}</td>
                        <td className="p-2 text-right figure">
                          {group.amountExVat === null ? "—" : f.number(group.amountExVat, 2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t("notProvided")}</p>
            )}
          </details>{" "}
          <ReviewExportPanel
            key={data.jobId}
            jobId={data.jobId}
            runId={data.runId}
            filters={filters}
            canReview={canReview}
          />
        </>
      )}
      {ready && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!canRead || state.loading}
          onClick={() => setReload((value) => value + 1)}
        >
          <RefreshCw aria-hidden />
          {t("refresh")}
        </Button>
      )}
    </section>
  );
}
