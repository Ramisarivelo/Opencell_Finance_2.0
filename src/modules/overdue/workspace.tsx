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
import type { IsoDate } from "@/lib/core/dates";
import { frDate, frNumber } from "@/lib/core/format";
import { downloadWorkbook, newWorkbook } from "@/lib/excel/workbook";
import { cn } from "@/lib/utils";
import { overdueState, simulatePennylane, validateOverdue } from "./actions";
import { HistoryDialog } from "./history-dialog";
import { money, OverdueTable, type RowDraft } from "./overdue-table";
import {
  filterRows,
  type RowVisual,
  refreshDue,
  rowVisual,
  SEGMENTS,
  type Segment,
  segmentCounts,
  summarize,
  syncAgeLabel,
} from "./row-state";
import { expectedDate } from "./rules";
import type { OverdueRow, SyncStats } from "./types";

type State = Awaited<ReturnType<typeof overdueState>>;
type SyncMode = "auto" | "incremental" | "full";
type Success = { validated: number; unchanged: number };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const BUCKET_SHADES = ["bg-navy/20", "bg-navy/35", "bg-navy/55", "bg-navy/75", "bg-navy"];
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

function syncSummary(stats: SyncStats): string[] {
  const parts: string[] = [];
  if (stats.added)
    parts.push(plural(stats.added, "nouvelle facture à traiter", "nouvelles factures à traiter"));
  if (stats.updated) parts.push(plural(stats.updated, "facture mise à jour", "factures mises à jour"));
  if (stats.dropped)
    parts.push(plural(stats.dropped, "facture soldée retirée", "factures soldées ou retirées"));
  return parts;
}

export function OverdueWorkspace() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<{ label: string; ratio: number | null } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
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
          if (!response.ok) throw new Error(result.error ?? "Synchronisation impossible.");
          if (result.skipped) return;
          if (result.conflict) {
            await sleep(800);
            body = { resume: true };
            continue;
          }
          if (result.phase === "details" && result.total > 0) {
            setProgress({
              label: `Lecture des factures et des lignes : ${result.done} sur ${result.total}`,
              ratio: result.done / result.total,
            });
          } else {
            setProgress({
              label: `Interrogation de Pennylane : ${result.scanned} factures parcourues`,
              ratio: null,
            });
          }
          if (result.complete) {
            const next = await reload();
            const parts = result.stats ? syncSummary(result.stats) : [];
            if (parts.length) toast.success(parts.join(" · "));
            else if (mode !== "auto") toast.success("Déjà à jour.");
            if (result.stats?.anomalies && next) {
              toast.warning(
                plural(
                  result.stats.anomalies,
                  "donnée Pennylane inexploitable",
                  "données Pennylane inexploitables",
                ),
              );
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
    [reload],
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
      setError("Délai attendu : 0 à 730 jours.");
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
    await downloadWorkbook(book, "Factures-en-retard.xlsx");
  }

  async function simulate(action: "new" | "paid" | "partial" | "reset") {
    await simulatePennylane(action);
    toast.message(
      action === "reset" ? "Faux Pennylane réinitialisé." : "Modification simulée côté Pennylane.",
    );
  }

  const total = summary.total[0];
  const configured = state?.setup.configured ?? true;
  const empty = state && rows.length === 0;
  const bucketTotal = summary.buckets.reduce((acc, b) => acc + Number(b.amount), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Factures en retard"
        description="Factures échues et impayées de Pennylane. Validez les dates de paiement attendues : Power BI les reprend aussitôt."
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
              {syncing ? "Synchronisation…" : syncAgeLabel(state?.sync.lastSyncAt ?? null, now)}
            </span>
            <Button
              variant="outline"
              disabled={syncing || !configured}
              onClick={() => runSync("incremental")}
            >
              <RefreshCw className={cn(syncing && "animate-spin")} />
              Actualiser
            </Button>
            <Button variant="outline" disabled={visible.length === 0} onClick={exportExcel}>
              <Download />
              Exporter Excel
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon" aria-label="Plus d’actions" disabled={syncing} />}
              >
                <Ellipsis />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => runSync("full")}>
                  Resynchroniser tout (lecture complète de Pennylane)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      {!configured && state?.setup.error && (
        <div className="glass flex items-start gap-3 p-4 text-sm" role="alert">
          <TriangleAlert className="mt-0.5 size-4 text-warning" aria-hidden />
          <div>
            <p className="font-medium text-ink">Pennylane n’est pas configuré</p>
            <p className="text-muted-foreground">{state.setup.error}</p>
          </div>
        </div>
      )}
      {error && (
        <div className="glass flex items-start gap-3 border-destructive/30 p-4 text-sm" role="alert">
          <TriangleAlert className="mt-0.5 size-4 text-destructive" aria-hidden />
          <p className="flex-1 text-destructive">{error}</p>
          <Button variant="ghost" size="icon-xs" aria-label="Fermer" onClick={() => setError("")}>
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
            <span className="font-semibold">
              {plural(success.validated, "date validée", "dates validées")}, disponibles dans Power BI.
            </span>
            {success.unchanged > 0 && (
              <span className="ml-1 opacity-80">
                {plural(success.unchanged, "facture inchangée", "factures inchangées")}.
              </span>
            )}
          </p>
          <Button variant="ghost" size="icon-xs" aria-label="Fermer" onClick={() => setSuccess(null)}>
            <X />
          </Button>
        </output>
      )}

      <section aria-label="Indicateurs" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Total en retard"
          value={state ? (total ? money(total.amount, total.currency) : "—") : "…"}
          context={
            state
              ? `${plural(summary.count, "facture", "factures")}${summary.otherCurrencies ? " · autres devises à part" : ""}`
              : undefined
          }
        />
        <KpiCard
          label="À traiter"
          tone="brand"
          value={state ? String(counts["À traiter"]) : "…"}
          context={
            state ? (
              summary.todo[0] ? (
                <span className="figure">{money(summary.todo[0].amount, summary.todo[0].currency)}</span>
              ) : (
                "Rien à traiter"
              )
            ) : undefined
          }
        />
        <KpiCard
          label="Traitées"
          value={state ? String(counts.Traité) : "…"}
          context="Date attendue validée, lue par Power BI"
        />
        <KpiCard
          label="Dates à corriger"
          tone={alertCount > 0 ? "negative" : "neutral"}
          value={state ? String(alertCount) : "…"}
          context="Date attendue avant le mois en cours"
        />
      </section>

      {state && rows.length > 0 && (
        <section className="glass space-y-3 p-[18px]" aria-label="Ancienneté des retards">
          <div className="flex items-baseline justify-between">
            <h2 className="font-heading text-base font-semibold text-ink">Ancienneté des retards</h2>
            <span className="text-xs text-muted-foreground">
              Soldes en {summary.bucketCurrency}
              {summary.otherCurrencies ? " (autres devises exclues)" : ""}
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
                  <span className={cn("size-2 rounded-full", BUCKET_SHADES[i])} aria-hidden />
                  {b.bucket}
                </dt>
                <dd className="figure mt-0.5 text-sm text-ink">{money(b.amount, summary.bucketCurrency)}</dd>
                <dd className="text-xs text-muted-foreground">{plural(b.count, "facture", "factures")}</dd>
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
          <TabsList aria-label="Statut de traitement">
            {SEGMENTS.map((s) => (
              <TabsTrigger key={s} value={s} className="px-3">
                {s}
                <span className="figure rounded-md bg-ink/8 px-1.5 text-[11px] text-ink-2">{counts[s]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-4">
          <ul
            className="hidden items-center gap-4 text-xs text-muted-foreground lg:flex"
            aria-label="Légende"
          >
            <li className="flex items-center gap-1.5">
              <span
                className="h-3.5 w-5 rounded-[4px] outline-[1.5px] -outline-offset-[1.5px] outline-success/60"
                aria-hidden
              />
              Règlement attendu ce mois-ci
            </li>
            <li className="flex items-center gap-1.5">
              <TriangleAlert className="size-3.5 text-warning" aria-hidden />
              Date avant le mois en cours
            </li>
          </ul>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Rechercher une facture ou un client"
              placeholder="Facture ou client"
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
            {plural(selectedRows.length, "facture sélectionnée", "factures sélectionnées")}
          </span>
          <span className="h-5 w-px bg-line" aria-hidden />
          <span className="text-xs text-muted-foreground">Échéance +</span>
          {[30, 60, 90].map((days) => (
            <Button key={days} variant="outline" size="sm" onClick={() => applyRule(days)}>
              {days} j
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
              aria-label="Délai personnalisé en jours"
              className="figure h-7 w-16 text-right text-[13px]"
              type="number"
              min={0}
              max={730}
              value={customDays}
              onChange={(e) => setCustomDays(e.target.value)}
            />
            <Button type="submit" variant="outline" size="sm">
              Appliquer
            </Button>
          </form>
          {selectedAlerts > 0 && (
            <span className="flex items-center gap-1 text-xs text-warning">
              <TriangleAlert className="size-3.5" aria-hidden />
              {plural(selectedAlerts, "date avant le mois en cours", "dates avant le mois en cours")}
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              Désélectionner
            </Button>
            <Button disabled={validating} onClick={validateSelection}>
              {validating ? "Validation…" : "Valider la sélection"}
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
                ? "Première synchronisation avec Pennylane…"
                : "Aucune facture en retard"
              : segment === "À traiter" && !query
                ? "Tout est traité"
                : "Aucun résultat"}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {empty
              ? syncing
                ? "Les factures échues apparaissent dès la fin de la lecture."
                : configured
                  ? "Aucune facture échue et impayée n’est connue. Cliquez sur Actualiser pour interroger Pennylane."
                  : "Configurez Pennylane pour lire les factures."
              : segment === "À traiter" && !query
                ? `Les ${counts.Traité} factures en retard ont une date de paiement attendue validée. Une nouvelle facture échue apparaîtra ici.`
                : "Modifiez la recherche ou le statut affiché."}
          </p>
          {segment !== "Toutes" && !empty && counts.Toutes > 0 && (
            <Button variant="outline" className="mt-4" onClick={() => setSegment("Toutes")}>
              Voir toutes les factures
            </Button>
          )}
        </div>
      )}

      {state && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(visible.length, "facture affichée", "factures affichées")} · échéance dépassée avant le{" "}
          <span className="figure">{frDate(today)}</span>
          {state.sync.lastStats && (
            <>
              {" "}
              · dernière synchronisation {state.sync.lastStats.mode === "full" ? "complète" : "incrémentale"}{" "}
              : {frNumber(state.sync.lastStats.scanned, 0)} lues, {state.sync.lastStats.added} ajoutées,{" "}
              {state.sync.lastStats.updated} mises à jour, {state.sync.lastStats.dropped} retirées
              {state.sync.lastStats.anomalies > 0 && `, ${state.sync.lastStats.anomalies} anomalies`}
            </>
          )}
        </p>
      )}

      {state?.setup.fixture && (
        <div className="glass flex flex-wrap items-center gap-2 border-dashed p-3 text-xs">
          <FlaskConical className="size-4 text-info" aria-hidden />
          <span className="mr-2 font-medium text-ink">Démonstration (faux Pennylane local) : simuler</span>
          <Button size="xs" variant="outline" onClick={() => simulate("new")}>
            Nouvelle facture échue
          </Button>
          <Button size="xs" variant="outline" onClick={() => simulate("paid")}>
            Règlement total
          </Button>
          <Button size="xs" variant="outline" onClick={() => simulate("partial")}>
            Règlement partiel
          </Button>
          <Button size="xs" variant="ghost" onClick={() => simulate("reset")}>
            Réinitialiser
          </Button>
        </div>
      )}

      <HistoryDialog row={historyRow} onClose={() => setHistoryRow(null)} />
    </div>
  );
}
