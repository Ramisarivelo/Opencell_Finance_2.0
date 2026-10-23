"use client";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import type { BillingSource } from "@/lib/contracts/billing-source";
import type { ForecastResult, GeneratedIssue } from "../engine/forecast/generate";
import type { ManualField } from "../engine/reference/manual";
import type { CompletionCandidate } from "../engine/views";
import { issueText } from "../issue-text";
import { MOVEMENTS, summarizeSource } from "../summary";

type Props = {
  source: BillingSource;
  closing: string;
  result: ForecastResult | null;
  computationError: string;
  candidates: CompletionCandidate[];
  onComplete: (candidate: CompletionCandidate) => void;
};

const ISSUES_SHOWN = 8;
const LOCATIONS_SHOWN = 6;

export function StepCheck({ source, closing, result, computationError, candidates, onComplete }: Props) {
  const t = useTranslations("billing");
  const f = useFormat();
  const text = (issue: Parameters<typeof issueText>[2]) => issueText(t, f, issue);
  const summaries = useMemo(() => summarizeSource(source.records, closing), [source, closing]);
  const [scenario, setScenario] = useState<string>("");
  const current = summaries.find((s) => s.scenario === scenario) ?? summaries[0];
  const [showAllIssues, setShowAllIssues] = useState(false);
  const [showAvailable, setShowAvailable] = useState(false);
  const errors: GeneratedIssue[] = result?.errors ?? [];
  const warnings: GeneratedIssue[] = result?.warnings ?? [];
  const issues = [...errors, ...warnings];
  const visibleIssues = showAllIssues ? issues : issues.slice(0, ISSUES_SHOWN);
  const toComplete = candidates.filter((c) => c.needs.length > 0);
  const listed = showAvailable ? candidates : toComplete;
  const money = (v: string) => f.number(v, 0);
  /** Emplacement dans le classeur : feuille, puis cellules (ou lignes) concernées. */
  const where = (issue: GeneratedIssue) => {
    const places = (issue.locations ?? []).map(
      (l) => l.cell ?? (l.row !== null ? t("check.issues.row", { row: l.row }) : ""),
    );
    const shown = places.filter(Boolean).slice(0, LOCATIONS_SHOWN);
    const rest = (issue.count ?? places.length) - shown.length;
    const cells = shown.join(", ") + (shown.length && rest > 0 ? ` +${rest}` : "");
    return [issue.sheet?.trim(), cells].filter(Boolean).join(" · ");
  };
  const blockingCount = errors.length + (computationError ? 1 : 0);

  return (
    <div className="space-y-5">
      <output
        className={`glass flex items-center gap-3 p-4 text-sm ${blockingCount ? "text-destructive" : "text-success"}`}
        data-float
      >
        {blockingCount ? (
          <TriangleAlert className="size-5 shrink-0" strokeWidth={1.8} />
        ) : (
          <CircleCheck className="size-5 shrink-0" strokeWidth={1.8} />
        )}
        <span className="font-medium">
          {blockingCount
            ? t("check.blocked", { count: blockingCount })
            : t("check.ok", { rows: f.number(result?.metadata.generatedRows ?? 0, 0) })}
        </span>
      </output>

      {summaries.length > 1 && (
        <div role="tablist" aria-label={t("check.scenarioAria")} className="flex flex-wrap gap-2">
          {summaries.map((s) => (
            <button
              key={s.scenario}
              type="button"
              role="tab"
              aria-selected={s.scenario === current?.scenario}
              onClick={() => setScenario(s.scenario)}
              className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-ink-2 outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-selected:border-brand aria-selected:bg-brand-tint aria-selected:text-brand-text"
            >
              {source.metadata.scenarioLabels[s.scenario] ?? s.scenario}
            </button>
          ))}
        </div>
      )}

      {current && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-float>
            <KpiCard
              tone="brand"
              label={t("check.mrrClosing", { month: f.month(closing) })}
              value={money(current.closingMrr)}
              context={t("check.perMonth")}
            />
            {current.years.map((y) => (
              <KpiCard
                key={`mrr-${y.year}`}
                label={t("check.yearEndMrr", { n: y.index, year: y.year })}
                value={money(y.yearEndMrr)}
                context={
                  y.lastMonth.endsWith("-12")
                    ? t("check.decemberEnd")
                    : t("check.lastMonth", { month: f.month(y.lastMonth) })
                }
              />
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-float>
            {current.years.map((y) => (
              <KpiCard
                key={`rev-${y.year}`}
                label={t("check.revenue", { n: y.index, year: y.year })}
                value={money(y.revenue)}
                context={t("check.split", { licensing: money(y.licensing), services: money(y.services) })}
              />
            ))}
          </div>
          <div className="glass overflow-x-auto p-1" data-float>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("check.table.measure")}</TableHead>
                  {current.years.map((y) => (
                    <TableHead key={y.year} className="text-right">
                      {t("check.table.year", { n: y.index, year: y.year })}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {MOVEMENTS.map((m) => (
                  <TableRow key={m}>
                    <TableCell>{t(`check.movements.${m}`)}</TableCell>
                    {current.years.map((y) => (
                      <TableCell key={y.year} className="figure text-right">
                        {y.movements[m] === "0.00" ? "—" : money(y.movements[m])}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell>{t("check.table.licensing")}</TableCell>
                  {current.years.map((y) => (
                    <TableCell key={y.year} className="figure text-right">
                      {money(y.licensing)}
                    </TableCell>
                  ))}
                </TableRow>
                <TableRow>
                  <TableCell>{t("check.table.services")}</TableCell>
                  {current.years.map((y) => (
                    <TableCell key={y.year} className="figure text-right">
                      {y.services === "0.00" ? "—" : money(y.services)}
                    </TableCell>
                  ))}
                </TableRow>
              </TableBody>
            </Table>
            <p className="px-3 pt-1 pb-2 text-xs text-muted-foreground">{t("check.note")}</p>
          </div>
        </>
      )}

      <div className="glass p-4 md:p-5" data-float>
        <h3 className="mb-3 font-heading text-base font-semibold text-ink">
          {t("check.issues.title", { count: issues.length })}
        </h3>
        {computationError && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {computationError}
          </p>
        )}
        {issues.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("check.issues.none")}</p>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {visibleIssues.map((issue, i) => (
                <li
                  key={`${issue.code}-${issue.scenario}-${i}`}
                  className="flex items-start gap-3 py-2 text-sm"
                >
                  <Badge variant={issue.blocking ? "danger" : "warning"} className="mt-0.5 shrink-0">
                    {issue.blocking ? t("check.issues.blocking") : t("check.issues.warning")}
                  </Badge>
                  <span className="min-w-0 flex-1 text-ink-2">
                    {issue.scenario ? (
                      <span className="figure mr-1.5 text-xs text-muted-foreground">{issue.scenario}</span>
                    ) : null}
                    {text(issue)}
                    {where(issue) && (
                      <span className="figure mt-0.5 block text-xs text-muted-foreground">
                        {where(issue)}
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {issues.length > ISSUES_SHOWN && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-2"
                onClick={() => setShowAllIssues(!showAllIssues)}
              >
                {showAllIssues
                  ? t("check.issues.less")
                  : t("check.issues.more", { count: issues.length - ISSUES_SHOWN })}
              </Button>
            )}
          </>
        )}
      </div>

      <div className="glass p-4 md:p-5" data-float>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-heading text-base font-semibold text-ink">
            {t("completion.title")}{" "}
            <span className="figure text-muted-foreground">({toComplete.length})</span>
          </h3>
          {candidates.length > toComplete.length && (
            <Button variant="ghost" size="sm" onClick={() => setShowAvailable(!showAvailable)}>
              {showAvailable
                ? t("check.completion.onlyMissing")
                : t("check.completion.showAll", { count: candidates.length })}
            </Button>
          )}
        </div>
        {listed.length === 0 && <p className="text-sm text-muted-foreground">{t("check.completion.none")}</p>}
        <div className="max-h-96 divide-y divide-border overflow-auto">
          {listed.map((c) => (
            <div key={c.key} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm text-ink">
                  {c.customer} · {c.projectCode ?? t("completion.noCode")}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {c.needs.map((n: ManualField) => t(`fields.${n}`)).join(", ") || t("completion.available")}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => onComplete(c)}>
                {t("completion.action")}
              </Button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
