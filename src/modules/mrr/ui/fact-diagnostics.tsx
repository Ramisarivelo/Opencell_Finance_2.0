import { Download, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { KpiCard } from "@/components/shell/kpi-card";
import { SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { addMonths, monthRange, todayParis } from "@/lib/core/dates";
import { cn } from "@/lib/utils";
import type { DaxClass } from "../engine/codes";
import type { CodeLookup, FactDiagnostics, OriginRow } from "../server/diagnostics";
import { saveForecastSources } from "../server/diagnostics-actions";

const TYPE_VARIANT: Record<string, "success" | "warning" | "info" | "danger" | "brand" | "ink"> = {
  New: "success",
  Reactivation: "success",
  Upsell: "info",
  Downsell: "warning",
  Churn: "danger",
};

function Distinct({ title, items }: { title: string; items: { value: string; rows: number }[] }) {
  const t = useTranslations("mrr");
  const f = useFormat();
  return (
    <div className="min-w-0">
      <div className="mb-1.5 text-[13px] font-medium text-ink">{title}</div>
      <div className="flex flex-wrap gap-1.5">
        {items.length === 0 && <span className="text-[13px] text-muted-foreground">—</span>}
        {items.slice(0, 24).map((item) => (
          <Badge key={item.value} variant="ink" title={t("diagnostics.distinct.rows", { count: item.rows })}>
            {item.value} <span className="figure ml-1 opacity-70">{f.number(item.rows, 0)}</span>
          </Badge>
        ))}
        {items.length > 24 && <span className="text-[13px] text-muted-foreground">+{items.length - 24}</span>}
      </div>
    </div>
  );
}

function OriginTable({ rows, months }: { rows: OriginRow[]; months: string[] }) {
  const t = useTranslations("mrr");
  const f = useFormat();
  if (rows.length === 0) {
    return <p className="px-[22px] py-4 text-sm text-muted-foreground">{t("diagnostics.origin.none")}</p>;
  }
  const totals = new Map<string, { rows: number; mrr: number }>();
  for (const row of rows) {
    if (row.origin !== "Réel") continue;
    for (const month of months) {
      const cell = row.months.get(month);
      if (!cell) continue;
      const total = totals.get(month) ?? { rows: 0, mrr: 0 };
      total.rows += cell.rows;
      total.mrr += cell.mrr.toNumber();
      totals.set(month, total);
    }
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="border-b border-ink/15 text-left text-muted-foreground">
            <th className="sticky left-0 z-10 bg-card px-3 py-2 font-medium">
              {t("diagnostics.origin.header")}
            </th>
            {months.map((m) => (
              <th key={m} className="whitespace-nowrap px-2 py-2 text-right font-medium">
                {f.month(m)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.origin}${row.source}${row.scenario}`} className="border-b border-line/60">
              <td className="sticky left-0 z-10 whitespace-nowrap bg-card px-3 py-1.5">
                <Badge variant={row.origin === "Réel" ? "brand" : "info"}>
                  {row.origin === "Réel" ? t("diagnostics.origin.real") : t("diagnostics.origin.forecast")}
                </Badge>{" "}
                <span className="font-medium text-ink">{row.source}</span>
                <span className="text-muted-foreground"> · {row.scenario}</span>
              </td>
              {months.map((m) => {
                const cell = row.months.get(m);
                return (
                  <td key={m} className="whitespace-nowrap px-2 py-1.5 text-right align-top">
                    {cell ? (
                      <>
                        <div className="figure">{f.number(cell.mrr.toNumber(), 0)}</div>
                        <div className="figure text-[11px] text-muted-foreground">
                          {t("diagnostics.origin.rowsShort", { count: cell.rows })}
                        </div>
                      </>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr className="bg-ink/[0.03] font-medium">
            <td className="sticky left-0 z-10 bg-card px-3 py-1.5">{t("diagnostics.origin.totalReal")}</td>
            {months.map((m) => (
              <td key={m} className="figure whitespace-nowrap px-2 py-1.5 text-right">
                {totals.has(m) ? f.number(totals.get(m)?.mrr ?? 0, 0) : "—"}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Lookup({ lookup }: { lookup: CodeLookup }) {
  const t = useTranslations("mrr");
  const f = useFormat();
  return (
    <div className="space-y-5 px-[22px] py-4">
      <div className="font-medium text-ink">
        {lookup.code}
        {lookup.projectName && <span className="text-muted-foreground"> · {lookup.projectName}</span>}
      </div>
      {lookup.scenarios.map((scenario) => (
        <div key={scenario.key} className="overflow-x-auto">
          <div className="mb-1 text-[13px] font-medium text-ink">{scenario.label}</div>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-ink/15 text-muted-foreground">
                <th className="sticky left-0 bg-card px-2 py-1.5 text-left font-medium">
                  {t("diagnostics.lookup.subCategory")}
                </th>
                {scenario.months.map((m) => (
                  <th key={m} className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                    {f.month(m)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {scenario.products.map((p) => (
                <tr key={p.product} className="border-b border-line/60">
                  <td className="sticky left-0 whitespace-nowrap bg-card px-2 py-1">{p.product}</td>
                  {p.values.map((v, i) => (
                    <td key={scenario.months[i]} className="figure px-2 py-1 text-right">
                      {Number(v) === 0 ? "—" : f.number(Number(v), 0)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-medium">
                <td className="sticky left-0 bg-card px-2 py-1">{t("diagnostics.lookup.codeMrr")}</td>
                {scenario.total.map((v, i) => (
                  <td key={scenario.months[i]} className="figure px-2 py-1 text-right">
                    {Number(v) === 0 ? "—" : f.number(Number(v), 0)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="sticky left-0 bg-card px-2 py-1">
                  {t("diagnostics.lookup.detectedMovement")}
                </td>
                {scenario.types.map((type: DaxClass, i) => (
                  <td key={scenario.months[i]} className="px-2 py-1 text-right align-top">
                    {type === "Carry-over" || type === "No MRR" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <>
                        <Badge variant={TYPE_VARIANT[type] ?? "ink"}>{type}</Badge>
                        <div className="figure text-[11px] text-muted-foreground">
                          {f.number(Number(scenario.delta[i]), 0)}
                        </div>
                      </>
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ))}
      {lookup.realRaw.length > 0 && (
        <div className="overflow-x-auto">
          <div className="mb-1 text-[13px] font-medium text-ink">{t("diagnostics.lookup.rawReal")}</div>
          <table className="w-full text-[12.5px]">
            <tbody>
              {lookup.realRaw.map((r) => {
                const months = Object.keys(r.values).sort();
                return (
                  <tr key={r.product} className="border-b border-line/60">
                    <td className="whitespace-nowrap px-2 py-1 align-top font-medium">{r.product}</td>
                    <td className="px-2 py-1">
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5">
                        {months.map((m) => (
                          <span key={m} className="whitespace-nowrap">
                            {f.month(m)} <span className="figure">{f.number(Number(r.values[m]), 0)}</span>
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Panneau « Contrôle Fact_Revenue » : tout est calculé côté serveur depuis les instantanés stockés pour
 * comparer rapidement avec Power BI (voir docs/fact-revenue-mrr-diagnostic.md).
 */
export function FactDiagnosticsPanel({
  data,
  query,
  closing,
  lookup,
}: {
  data: FactDiagnostics;
  query: string;
  closing: string;
  lookup: { matches: string[]; lookups: CodeLookup[] } | null;
}) {
  const t = useTranslations("mrr");
  const f = useFormat();
  const today = todayParis().slice(0, 7);
  const months = monthRange(addMonths(today, -18), addMonths(today, 6));
  const q = data.quality;
  const noData = !data.real.snapshot && !data.forecast.snapshot;
  const selected = new Set(data.forecast.selectedSources ?? []);
  return (
    <section className="mt-10" aria-labelledby="controle-fact-revenue">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <SectionTitle>
            <span id="controle-fact-revenue">{t("diagnostics.title")}</span>
          </SectionTitle>
          <p className="mt-1 max-w-3xl text-[13px] text-muted-foreground">
            {t.rich("diagnostics.intro", {
              code: (chunks) => <code className="figure">{chunks}</code>,
            })}
          </p>
        </div>
        <a href="/api/mrr/diagnostic" download className={cn(buttonVariants({ variant: "outline" }))}>
          <Download />
          {t("diagnostics.exportCsv")}
        </a>
      </div>

      {noData ? (
        <div className="glass px-[22px] py-4 text-sm text-muted-foreground">
          {t("diagnostics.noSnapshot")}
        </div>
      ) : (
        <div className="space-y-5">
          <div className="grid gap-[18px] sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label={t("diagnostics.kpi.realRows")}
              value={f.number(q.realRows, 0)}
              context={
                data.real.snapshot
                  ? data.real.snapshot.hasMrrColumn
                    ? t("diagnostics.kpi.mrrColumnPresent")
                    : t("diagnostics.kpi.mrrColumnMissing")
                  : t("diagnostics.kpi.noSnapshot")
              }
              tone={data.real.snapshot && !data.real.snapshot.hasMrrColumn ? "negative" : "neutral"}
            />
            <KpiCard
              label={t("diagnostics.kpi.forecastRows")}
              value={f.number(q.forecastRows, 0)}
              context={t("diagnostics.kpi.forecastRowsContext")}
            />
            <KpiCard
              label={t("diagnostics.kpi.emptyMrr")}
              value={`${f.number(q.realEmptyMrr, 0)} · ${f.number(q.forecastEmptyMrr, 0)}`}
              context={t("diagnostics.kpi.emptyMrrContext", { count: q.realUnreadableMrr })}
              tone={q.realEmptyMrr > 0 ? "negative" : "neutral"}
            />
            <KpiCard
              label={t("diagnostics.kpi.unreadablePeriod")}
              value={f.number(q.realUnreadablePeriod, 0)}
              context={t("diagnostics.kpi.unreadablePeriodContext")}
              tone={q.realUnreadablePeriod > 0 ? "negative" : "neutral"}
            />
            <KpiCard
              label={t("diagnostics.kpi.duplicates")}
              value={f.number(q.duplicateGroups, 0)}
              context={t("diagnostics.kpi.duplicatesContext", { count: q.duplicateRows })}
              tone={q.duplicateGroups > 0 ? "negative" : "neutral"}
            />
            <KpiCard
              label={t("diagnostics.kpi.collapsed")}
              value={f.number(q.collapsed, 0)}
              context={t("diagnostics.kpi.collapsedContext")}
            />
            <KpiCard
              label={t("diagnostics.kpi.forecastDuplicates")}
              value={f.number(q.forecastDuplicateGroups, 0)}
              context={t("diagnostics.kpi.forecastDuplicatesContext")}
            />
            <KpiCard
              label={t("diagnostics.kpi.realExtraction")}
              value={data.real.snapshot ? f.date(data.real.snapshot.fetchedAt.slice(0, 10)) : "—"}
              context={
                data.real.snapshot ? t("diagnostics.kpi.by", { name: data.real.snapshot.fetchedBy }) : "—"
              }
            />
          </div>

          {[...(data.real.snapshot?.warnings ?? []), ...(data.forecast.snapshot?.warnings ?? [])].length >
            0 && (
            <div className="glass border-l-4 border-warning px-[22px] py-3 text-[13px]">
              <div className="mb-1 font-medium text-ink">{t("diagnostics.warnings")}</div>
              <ul className="list-disc space-y-0.5 pl-5">
                {[...(data.real.snapshot?.warnings ?? []), ...(data.forecast.snapshot?.warnings ?? [])].map(
                  (w) => (
                    <li key={w}>{w}</li>
                  ),
                )}
              </ul>
            </div>
          )}

          <div className="glass px-[22px] py-4">
            <div className="mb-3 font-medium text-ink">{t("diagnostics.distinct.title")}</div>
            <div className="grid gap-4 md:grid-cols-3">
              <Distinct title={t("diagnostics.distinct.sourceReal")} items={data.real.sources} />
              <Distinct title={t("diagnostics.distinct.transTypeReal")} items={data.real.transTypes} />
              <Distinct title={t("diagnostics.distinct.scenarioReal")} items={data.real.scenarios} />
              <Distinct title={t("diagnostics.distinct.sourceForecast")} items={data.forecast.sources} />
              <Distinct
                title={t("diagnostics.distinct.transTypeForecast")}
                items={data.forecast.transTypes}
              />
              <Distinct title={t("diagnostics.distinct.scenarioForecast")} items={data.forecast.scenarios} />
            </div>
          </div>

          <div className="glass py-2">
            <div className="px-[22px] pb-2 pt-2 font-medium text-ink">
              {t("diagnostics.table.title")}{" "}
              <span className="font-normal text-muted-foreground">{t("diagnostics.table.hint")}</span>
            </div>
            <OriginTable rows={data.table} months={months} />
          </div>

          <div className="glass py-2">
            <div className="px-[22px] pb-2 pt-2 font-medium text-ink">
              {t("diagnostics.ps.title")}{" "}
              <span className="font-normal text-muted-foreground">
                {t("diagnostics.ps.hint", { month: f.month(data.ps.closing, true) })}
              </span>
            </div>
            {data.ps.missing ? (
              <p className="px-[22px] py-3 text-sm text-destructive">{t("diagnostics.ps.missing")}</p>
            ) : (
              <div className="space-y-4 overflow-x-auto px-[22px] pb-3 text-[13px]">
                <table className="w-full min-w-[420px]">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">{t("diagnostics.ps.scenarioHeader")}</th>
                      {data.ps.years.map((y) => (
                        <th key={y} className="py-1 pl-3 text-right font-medium">
                          {y}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.ps.scenarios.map((s) => (
                      <tr key={s.key} className="border-t border-line">
                        <td className="py-1 pr-3">{s.label}</td>
                        {s.totals.map((t, i) => (
                          <td key={data.ps.years[i]} className="figure py-1 pl-3 text-right">
                            {Number(t) === 0 ? "—" : f.number(Number(t), 0)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.ps.warnings.map((w) => (
                  <p key={w} className="text-warning">
                    {w}
                  </p>
                ))}
                <table className="w-full min-w-[520px]">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">{t("diagnostics.ps.categoryHeader")}</th>
                      {data.ps.rawYears.map((y) => (
                        <th key={y} className="py-1 pl-3 text-right font-medium">
                          {t("diagnostics.ps.rawYearHeader", { year: y })}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.ps.byCategory.map((g) => (
                      <tr key={`${g.origin}${g.source}${g.category}`} className="border-t border-line">
                        <td className="py-1 pr-3">
                          {g.origin === "Réel"
                            ? t("diagnostics.origin.real")
                            : t("diagnostics.origin.forecast")}{" "}
                          · {g.source} · {g.category} {g.ps && <Badge variant="brand">PS</Badge>}
                        </td>
                        {g.totals.map((t, i) => (
                          <td key={data.ps.rawYears[i]} className="figure py-1 pl-3 text-right">
                            {Number(t) === 0 ? "—" : f.number(Number(t), 0)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {data.forecast.origins.length > 0 && (
            <form action={saveForecastSources} className="glass px-[22px] py-4">
              <div className="mb-1 font-medium text-ink">{t("diagnostics.sources.title")}</div>
              <p className="mb-3 text-[13px] text-muted-foreground">{t("diagnostics.sources.help")}</p>
              <div className="flex flex-wrap gap-x-6 gap-y-2">
                {[...new Set(data.forecast.origins.map((o) => o.source))].map((source) => {
                  const rows = data.forecast.origins.filter((o) => o.source === source);
                  return (
                    <label key={source} className="flex items-start gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        name="source"
                        value={source}
                        defaultChecked={selected.has(source)}
                        className="mt-0.5"
                      />
                      <span>
                        <span className="font-medium text-ink">{source}</span>
                        {rows.map((r) => (
                          <span key={r.transType} className="block text-muted-foreground">
                            {r.transType} · {t("diagnostics.sources.line", { count: r.rows })}{" "}
                            <span className="figure">{f.number(Number(r.mrr), 0)}</span>
                          </span>
                        ))}
                      </span>
                    </label>
                  );
                })}
              </div>
              <Button type="submit" variant="outline" className="mt-3">
                {t("diagnostics.sources.save")}
              </Button>
            </form>
          )}

          <div className="glass">
            <form method="get" className="flex flex-wrap items-end gap-3 px-[22px] py-4">
              <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
                {t("diagnostics.search.codeLabel")}
                <input
                  name="code"
                  defaultValue={query}
                  placeholder={t("diagnostics.search.placeholder")}
                  className="h-9 w-64 rounded-lg border border-ink/20 bg-card px-3 text-sm text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
                {t("diagnostics.search.closingLabel")}
                <input
                  name="closing"
                  defaultValue={closing}
                  pattern="20\d{2}-(0[1-9]|1[0-2])"
                  className="h-9 w-32 rounded-lg border border-ink/20 bg-card px-3 text-sm text-ink"
                />
              </label>
              <Button type="submit" variant="outline">
                <Search />
                {t("diagnostics.search.submit")}
              </Button>
            </form>
            {lookup && lookup.matches.length === 0 && (
              <p className="border-t border-line px-[22px] py-4 text-sm text-muted-foreground">
                {t("diagnostics.search.noMatch", { query })}
              </p>
            )}
            {lookup && lookup.matches.length > 0 && (
              <div className="border-t border-line">
                <p className="px-[22px] pt-3 text-[13px] text-muted-foreground">
                  {t("diagnostics.search.found", {
                    count: lookup.matches.length,
                    detailed: lookup.matches.length > 5 ? "yes" : "no",
                    codes: lookup.matches.slice(0, 12).join(", "),
                    month: f.month(closing, true),
                  })}
                </p>
                <div className="divide-y divide-line">
                  {lookup.lookups.map((l) => (
                    <Lookup key={l.code} lookup={l} />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
