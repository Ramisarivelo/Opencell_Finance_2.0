"use client";
import {
  CheckCircle2,
  Download,
  Ellipsis,
  FlaskConical,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFormat } from "@/i18n/use-format";
import type { IsoDate } from "@/lib/core/dates";
import { downloadWorkbook, newWorkbook } from "@/lib/excel/workbook";
import { cn } from "@/lib/utils";
import { overdueState, simulatePennylane, validateOverdue } from "./actions";
import { HistoryDialog } from "./history-dialog";
import { money, OverdueTable, type RowDraft } from "./overdue-table";
import {
  bucketKey,
  filterRows,
  type RowVisual,
  refreshDue,
  rowVisual,
  SEGMENT_KEY,
  SEGMENTS,
  type Segment,
  segmentCounts,
  summarize,
  syncAge,
} from "./row-state";
import { expectedDate } from "./rules";
import type { OverdueRow, SyncStats } from "./types";

type State = Awaited<ReturnType<typeof overdueState>>;
type SyncMode = "auto" | "incremental" | "full";
type Success = { validated: number; unchanged: number };
type Translate = ReturnType<typeof useTranslations<"overdue">>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BUCKET_SHADES = ["bg-navy/20", "bg-navy/35", "bg-navy/55", "bg-navy/75", "bg-navy"];

function syncSummary(stats: SyncStats, t: Translate): string[] {
  const parts: string[] = [];
  if (stats.added) parts.push(t("sync.added", { count: stats.added }));
  if (stats.updated) parts.push(t("sync.updated", { count: stats.updated }));
  if (stats.dropped) parts.push(t("sync.dropped", { count: stats.dropped }));
  return parts;
}

export function OverdueWorkspace() {
  const t = useTranslations("overdue");
  const f = useFormat();
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<{ label: string; ratio: number | null } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Les segments gardent leurs codes internes (« À traiter », « Traité », « Toutes ») ; seul l'affichage est traduit.
  const [segment, setSegment] = useState<Segment>("À traiter");
  const [query, setQuery] = useState("");
  const [customDays, setCustomDays] = useState("45");
  const [validating, setValidating] = useState(false);
  const [success, setSuccess] = useState<Success | null>(null);
  const [historyRow, setHistoryRow] = useState<OverdueRow | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const syncingRef = useRef(false);
  const segmentChosen = useRef(false);

  const reload = useCallback(async () => {
    const next = await overdueState();
    setState(next);
    return next;
  }, []);

  /** Synchronisation par lots : le navigateur relance la route jusqu'à la fin. */
  const runSync = useCallback(
    async (mode: SyncMode) => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      setSyncing(true);
      setError("");
      let body: Record<string, boolean> =
        mode === "auto" ? { auto: true } : mode === "full" ? { full: true } : {};
      try {
        for (let guard = 0; guard < 2000; guard++) {
          const response = await fetch("/api/overdue/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error ?? t("errors.syncFailed"));
          if (result.skipped) return;
          if (result.conflict) {
            await sleep(800);
            body = { resume: true };
            continue;
          }
          if (result.phase === "details" && result.total > 0) {
            setProgress({
              label: t("sync.progressDetails", { done: result.done, total: result.total }),
              ratio: result.done / result.total,
            });
          } else {
            setProgress({ label: t("sync.progressScan", { scanned: result.scanned }), ratio: null });
          }
          if (result.complete) {
            const next = await reload();
            const parts = result.stats ? syncSummary(result.stats, t) : [];
            if (parts.length) toast.success(parts.join(" · "));
            else if (mode !== "auto") toast.success(t("sync.upToDate"));
            if (result.stats?.anomalies && next) {
              toast.warning(t("sync.anomalies", { count: result.stats.anomalies }));
            }
            return;
          }
          body = { resume: true };
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        syncingRef.current = false;
        setSyncing(false);
        setProgress(null);
      }
    },
    [reload, t],
  );

  useEffect(() => {
    overdueState()
      .then((next) => {
        setState(next);
        if (next.setup.configured && refreshDue(next.sync.lastSyncAt, Date.now())) void runSync("auto");
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [runSync]);

  // Horloge de l'indicateur « mis à jour il y a … » et actualisation silencieuse en tâche de fond.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (document.visibilityState === "visible") void runSync("auto");
    }, 30_000);
    return () => clearInterval(timer);
  }, [runSync]);

  const rows = state?.rows ?? [];
  const today = state?.today ?? "1970-01-01";
  const effectiveDate = useCallback(
    (row: OverdueRow) => drafts[row.invoiceId]?.date ?? row.expectedDate,
    [drafts],
  );
  const visuals = useMemo(() => {
    const out: Record<string, RowVisual> = {};
    for (const row of rows) {
      out[row.invoiceId] = rowVisual({ treatment: row.treatment, expectedDate: effectiveDate(row), today });
    }
    return out;
  }, [rows, effectiveDate, today]);
  const counts = segmentCounts(rows);
  const summary = useMemo(() => summarize(rows), [rows]);
  const alertCount = rows.filter((r) => visuals[r.invoiceId]?.alert).length;
  const visible = useMemo(() => filterRows(rows, segment, query), [rows, segment, query]);
  const age = syncAge(state?.sync.lastSyncAt ?? null, now);

  // Première ouverture : s'il n'y a rien à traiter, montrer directement les factures traitées.
  useEffect(() => {
    if (state && !segmentChosen.current && counts["À traiter"] === 0 && rows.length > 0) setSegment("Traité");
  }, [state, counts, rows.length]);

  const selectedRows = rows.filter((r) => selected.has(r.invoiceId));
  const selectedAlerts = selectedRows.filter((r) => visuals[r.invoiceId]?.alert).length;

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  function toggleAll(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const row of visible) {
        if (checked) next.add(row.invoiceId);
        else next.delete(row.invoiceId);
      }
      return next;
    });
  }
  function setDate(row: OverdueRow, date: IsoDate) {
    setSuccess(null);
    setDrafts((prev) => ({ ...prev, [row.invoiceId]: { date, origin: "manual", ruleDays: null } }));
    setSelected((prev) => new Set(prev).add(row.invoiceId));
  }
  function applyRule(days: number) {
    if (!Number.isInteger(days) || days < 0 || days > 730) {
      setError(t("selection.daysRange"));
      return;
    }
    setError("");
    setSuccess(null);
    setDrafts((prev) => ({
      ...prev,
      ...Object.fromEntries(
        selectedRows.map((r) => [
          r.invoiceId,
          { date: expectedDate(r.dueDate, days), origin: "rule", ruleDays: days } satisfies RowDraft,
        ]),
      ),
    }));
  }

  async function validateSelection() {
    if (selectedRows.length === 0) return;
    setValidating(true);
    setError("");
    try {
      const outcome = await validateOverdue(
        selectedRows.map((row) => {
          const draft = drafts[row.invoiceId];
          const suggested = row.treatment === "À traiter";
          return {
            invoiceId: row.invoiceId,
            expectedDate: draft?.date ?? row.expectedDate,
            expectedRevision: row.revision,
            origin: draft?.origin ?? (suggested ? "rule" : "manual"),
            ruleDays: draft ? draft.ruleDays : suggested ? 60 : null,
          };
        }),
      );
      if (!outcome.ok) {
        setError(outcome.error);
        if (outcome.conflict) await reload();
        return;
      }
      const validatedIds = new Set(selectedRows.map((r) => r.invoiceId));
      await reload();
      setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !validatedIds.has(id))));
      setSelected(new Set());
      setSuccess({ validated: outcome.validated, unchanged: outcome.unchanged });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setValidating(false);
    }
  }

  /**
   * Export Excel : les en-têtes reprennent ceux de Fact_Revenue / de la table Power BI et le statut
   * et la tranche gardent leurs valeurs d'origine (échange de données, pas d'interface) : non traduits.
   */
  async function exportExcel() {
    const book = await newWorkbook();
    const sheet = book.addWorksheet("overdue_invoices");
    const headers = [
      "Invoice ID",
      "Invoice Line ID",
      "Amount Incl VAT",
      "Base Amount Ex VAT",
      "Invoice date",
      "Due date",
      "Billable customer",
      "Date payment expected",
      "Currency",
      "Days past due",
      "Aging bucket",
      "Pennylane Invoice ID",
      "Statut",
    ];
    sheet.addRow(headers);
    for (const row of visible) {
      const lines = row.lines.length
        ? row.lines
        : [{ lineId: "", amountInclVat: row.total, baseAmountExVat: row.total }];
      for (const line of lines) {
        sheet.addRow([
          row.invoiceNumber,
          line.lineId,
          Number(line.amountInclVat),
          Number(line.baseAmountExVat),
          row.invoiceDate,
          row.dueDate,
          row.customer,
          effectiveDate(row),
          row.currency,
          row.daysPastDue,
          row.agingBucket,
          row.invoiceId,
          row.treatment,
        ]);
      }
    }
    await downloadWorkbook(book, t("export.fileName"));
  }

  async function simulate(action: "new" | "paid" | "partial" | "reset") {
    await simulatePennylane(action);
    toast.message(action === "reset" ? t("demo.resetDone") : t("demo.changed"));
  }

  const total = summary.total[0];
  const configured = state?.setup.configured ?? true;
  const empty = state && rows.length === 0;
  const bucketTotal = summary.buckets.reduce((acc, b) => acc + Number(b.amount), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <span
              className="mr-1 flex items-center gap-2 text-xs text-muted-foreground"
              aria-live="polite"
              data-testid="sync-age"
            >
              <span
                className={cn("size-2 rounded-full", syncing ? "animate-pulse bg-brand" : "bg-success")}
                aria-hidden
              />
              {syncing ? t("sync.running") : t(`sync.age.${age.kind}`, { count: age.count })}
            </span>
            <Button
              variant="outline"
              disabled={syncing || !configured}
              onClick={() => runSync("incremental")}
            >
              <RefreshCw className={cn(syncing && "animate-spin")} />
              {t("sync.refresh")}
            </Button>
            <Button variant="outline" disabled={visible.length === 0} onClick={exportExcel}>
              <Download />
              {t("sync.exportExcel")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon" aria-label={t("sync.moreActions")} disabled={syncing} />
                }
              >
                <Ellipsis />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => runSync("full")}>{t("sync.fullResync")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      {!configured && state?.setup.error && (
        <div className="glass flex items-start gap-3 p-4 text-sm" role="alert">
          <TriangleAlert className="mt-0.5 size-4 text-warning" aria-hidden />
          <div>
            <p className="font-medium text-ink">{t("setup.notConfigured")}</p>
            <p className="text-muted-foreground">
              {state.setup.errorCode === "credentials" ? t("errors.credentials") : state.setup.error}
            </p>
          </div>
        </div>
      )}
      {error && (
        <div className="glass flex items-start gap-3 border-destructive/30 p-4 text-sm" role="alert">
          <TriangleAlert className="mt-0.5 size-4 text-destructive" aria-hidden />
          <p className="flex-1 text-destructive">{error}</p>
          <Button variant="ghost" size="icon-xs" aria-label={t("common.close")} onClick={() => setError("")}>
            <X />
          </Button>
        </div>
      )}
      {syncing && progress && (
        <output className="glass block space-y-2 p-4 text-sm">
          <span className="block text-ink">{progress.label}</span>
          {progress.ratio !== null ? (
            <Progress value={Math.round(progress.ratio * 100)} />
          ) : (
            <Skeleton className="h-1.5 w-full" />
          )}
        </output>
      )}
      {success && (
        <output
          className="flex items-center gap-3 rounded-xl border border-success/30 bg-success-tint p-4 text-sm text-success"
          data-testid="validation-success"
        >
          <CheckCircle2 className="size-5 shrink-0" aria-hidden />
          <p className="flex-1">
            <span className="font-semibold">{t("success.validated", { count: success.validated })}</span>
            {success.unchanged > 0 && (
              <span className="ml-1 opacity-80">{t("success.unchanged", { count: success.unchanged })}</span>
            )}
          </p>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("common.close")}
            onClick={() => setSuccess(null)}
          >
            <X />
          </Button>
        </output>
      )}

      <section aria-label={t("kpi.label")} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={t("kpi.total")}
          value={state ? (total ? money(total.amount, total.currency, f) : "—") : "…"}
          context={
            state
              ? t("kpi.totalContext", {
                  count: summary.count,
                  mixed: summary.otherCurrencies ? "yes" : "no",
                })
              : undefined
          }
        />
        <KpiCard
          label={t("kpi.todo")}
          tone="brand"
          value={state ? String(counts["À traiter"]) : "…"}
          context={
            state ? (
              summary.todo[0] ? (
                <span className="figure">{money(summary.todo[0].amount, summary.todo[0].currency, f)}</span>
              ) : (
                t("kpi.nothingToProcess")
              )
            ) : undefined
          }
        />
        <KpiCard
          label={t("kpi.processed")}
          value={state ? String(counts.Traité) : "…"}
          context={t("kpi.processedContext")}
        />
        <KpiCard
          label={t("kpi.toFix")}
          tone={alertCount > 0 ? "negative" : "neutral"}
          value={state ? String(alertCount) : "…"}
          context={t("kpi.toFixContext")}
        />
      </section>

      {state && rows.length > 0 && (
        <section className="glass space-y-3 p-[18px]" aria-label={t("aging.title")}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 className="font-heading text-base font-semibold text-ink">{t("aging.title")}</h2>
            <span className="text-xs text-muted-foreground">
              {t("aging.balancesIn", { currency: summary.bucketCurrency })}
              {summary.otherCurrencies ? t("aging.otherExcluded") : ""}
            </span>
          </div>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
            {summary.buckets.map((b, i) => (
              <div
                key={b.bucket}
                className={BUCKET_SHADES[i]}
                style={{ width: `${bucketTotal > 0 ? (Number(b.amount) / bucketTotal) * 100 : 0}%` }}
              />
            ))}
          </div>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {summary.buckets.map((b, i) => (
              <div key={b.bucket} className="min-w-0">
                <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className={cn("size-2 shrink-0 rounded-full", BUCKET_SHADES[i])} aria-hidden />
                  {t(`aging.buckets.${bucketKey(b.bucket)}`)}
                </dt>
                <dd className="figure mt-0.5 text-sm text-ink">
                  {money(b.amount, summary.bucketCurrency, f)}
                </dd>
                <dd className="text-xs text-muted-foreground">{t("aging.invoices", { count: b.count })}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          value={segment}
          onValueChange={(value) => {
            segmentChosen.current = true;
            setSegment(value as Segment);
          }}
        >
          <TabsList aria-label={t("segments.label")}>
            {SEGMENTS.map((s) => (
              <TabsTrigger key={s} value={s} className="px-3">
                {t(`segments.${SEGMENT_KEY[s]}`)}
                <span className="figure rounded-md bg-ink/8 px-1.5 text-[11px] text-ink-2">{counts[s]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-4">
          <ul
            className="hidden items-center gap-4 text-xs text-muted-foreground lg:flex"
            aria-label={t("legend.label")}
          >
            <li className="flex items-center gap-1.5">
              <span
                className="h-3.5 w-5 rounded-[4px] outline-[1.5px] -outline-offset-[1.5px] outline-success/60"
                aria-hidden
              />
              {t("legend.ring")}
            </li>
            <li className="flex items-center gap-1.5">
              <TriangleAlert className="size-3.5 text-warning" aria-hidden />
              {t("legend.past")}
            </li>
          </ul>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t("search.label")}
              placeholder={t("search.placeholder")}
              className="w-64 pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {selectedRows.length > 0 && (
        <div
          className="glass sticky top-3 z-20 flex flex-wrap items-center gap-3 border-brand/30 px-4 py-3 shadow-lg"
          data-testid="selection-bar"
        >
          <span className="text-sm font-medium text-ink">
            {t("selection.count", { count: selectedRows.length })}
          </span>
          <span className="h-5 w-px bg-line" aria-hidden />
          <span className="text-xs text-muted-foreground">{t("selection.dueDatePlus")}</span>
          {[30, 60, 90].map((days) => (
            <Button key={days} variant="outline" size="sm" onClick={() => applyRule(days)}>
              {t("selection.days", { days })}
            </Button>
          ))}
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              applyRule(Number(customDays));
            }}
          >
            <Input
              aria-label={t("selection.customDays")}
              className="figure h-7 w-16 text-right text-[13px]"
              type="number"
              min={0}
              max={730}
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
            />
            <Button type="submit" variant="outline" size="sm">
              {t("selection.apply")}
            </Button>
          </form>
          {selectedAlerts > 0 && (
            <span className="flex items-center gap-1 text-xs text-warning">
              <TriangleAlert className="size-3.5" aria-hidden />
              {t("selection.alerts", { count: selectedAlerts })}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              {t("selection.clear")}
            </Button>
            <Button disabled={validating} onClick={validateSelection}>
              {validating ? t("selection.validating") : t("selection.validate")}
            </Button>
          </div>
        </div>
      )}

      {!state && !error ? (
        <div className="glass space-y-3 p-5">
          {["a", "b", "c", "d", "e"].map((k) => (
            <Skeleton key={k} className="h-9 w-full" />
          ))}
        </div>
      ) : visible.length > 0 ? (
        <OverdueTable
          rows={visible}
          drafts={drafts}
          visuals={visuals}
          selected={selected}
          onToggle={toggle}
          onToggleAll={toggleAll}
          onDate={setDate}
          onHistory={setHistoryRow}
        />
      ) : (
        <div className="glass px-6 py-12 text-center">
          <p className="font-heading text-base font-semibold text-ink">
            {empty
              ? syncing
                ? t("empty.firstSync")
                : t("empty.none")
              : segment === "À traiter" && !query
                ? t("empty.allDone")
                : t("empty.noResult")}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {empty
              ? syncing
                ? t("empty.firstSyncBody")
                : configured
                  ? t("empty.noneBody")
                  : t("empty.notConfiguredBody")
              : segment === "À traiter" && !query
                ? t("empty.allDoneBody", { count: counts.Traité })
                : t("empty.noResultBody")}
          </p>
          {segment !== "Toutes" && !empty && counts.Toutes > 0 && (
            <Button variant="outline" className="mt-4" onClick={() => setSegment("Toutes")}>
              {t("empty.showAll")}
            </Button>
          )}
        </div>
      )}

      {state && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("footer.shown", { count: visible.length, date: f.date(today) })}
          {state.sync.lastStats && (
            <>
              {" · "}
              {t("sync.lastRun", {
                mode: state.sync.lastStats.mode,
                scanned: f.number(state.sync.lastStats.scanned, 0),
                added: state.sync.lastStats.added,
                updated: state.sync.lastStats.updated,
                dropped: state.sync.lastStats.dropped,
              })}
              {state.sync.lastStats.anomalies > 0 &&
                t("sync.lastRunAnomalies", { count: state.sync.lastStats.anomalies })}
            </>
          )}
        </p>
      )}

      {state?.setup.fixture && (
        <div className="glass flex flex-wrap items-center gap-2 border-dashed p-3 text-xs">
          <FlaskConical className="size-4 text-info" aria-hidden />
          <span className="mr-2 font-medium text-ink">{t("demo.title")}</span>
          <Button size="xs" variant="outline" onClick={() => simulate("new")}>
            {t("demo.newInvoice")}
          </Button>
          <Button size="xs" variant="outline" onClick={() => simulate("paid")}>
            {t("demo.paidInFull")}
          </Button>
          <Button size="xs" variant="outline" onClick={() => simulate("partial")}>
            {t("demo.partial")}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => simulate("reset")}>
            {t("demo.reset")}
          </Button>
        </div>
      )}

      <HistoryDialog row={historyRow} onClose={() => setHistoryRow(null)} />
    </div>
  );
}
