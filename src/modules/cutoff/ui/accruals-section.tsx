"use client";
import { Database, Download, FileSpreadsheet, History, Plus, ReceiptText } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFormat } from "@/i18n/use-format";
import { lastDay } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { downloadWorkbook } from "@/lib/excel/workbook";
import type { ActiveFaeValidation } from "../accruals";
import {
  type ClosingSummary,
  cutoffState,
  loadFaeFromLedgerAction,
  loadFaeFromNeonAction,
  simulateCutoff,
} from "../actions";
import type { ExportVariant } from "../core/excel-export";
import type { ActionCode, Row } from "../core/types";
import type { VatReferential } from "../core/vat";
import { engines } from "../engines";
import { hasForecastInvoiceDate } from "../fae/neon-rows";
import { ChecksBar, JournalPreview } from "./checks";
import { SectionHeader } from "./closing-hero";
import { CompactGrid, type GridColumn, type GridItem } from "./compact-grid";
import { EntryPanel } from "./entry-panel";
import { FaeAccrualsCard } from "./fae-accruals";
import { FaePanel } from "./fae-panel";
import { FaeSourceBar, type LedgerStatus } from "./fae-source-bar";
import { EmptyState, StatStrip, WorkflowCard } from "./layout";
import { localizeMessage } from "./localize";
import { type EngineRun, runEngine } from "./run-engine";
import { combineStatus, previousClosing, totalOf } from "./section-helpers";
import { useCutoffDraft } from "./use-cutoff-draft";

type AccrualType = "FAE" | "AAE";
type Filter = "all" | AccrualType;

/** Colonnes affichées : tout tient dans le cadre, le reste est dans le détail de la ligne. */
const COLUMNS: GridColumn[] = [
  { id: "client", keys: ["Client"], width: "15%" },
  { id: "label", keys: ["Libellé facture"] },
  { id: "period", keys: ["Date début", "Date fin"], labelKey: "closing.grid.period", width: "12%" },
  { id: "ht", keys: ["Montant HT"], width: "12%" },
  { id: "vatRate", keys: ["TVA %"], width: "7%" },
  { id: "ttc", keys: ["TTC"], width: "11%" },
  { id: "analytic", keys: ["Code analytique"], width: "12%", collapseBelow: "xl" },
];

/**
 * Accruals : les factures à établir (FAE) et les avoirs à établir (AAE) d'une même clôture,
 * dans un seul tableau. S'ouvre sur la dernière clôture enregistrée ; la clôture suivante se
 * prépare en reprenant les lignes de la précédente.
 */
export function AccrualsSection({
  initialMonth,
  closings,
}: {
  initialMonth: string;
  closings: Record<ActionCode, ClosingSummary[]>;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const [month, setMonth] = useState(initialMonth);
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const fae = useCutoffDraft("FAE", month);
  const aae = useCutoffDraft("AAE", month);

  const loading = fae.loading || aae.loading;
  const dirty = fae.dirty || aae.dirty;
  const total = fae.rows.length + aae.rows.length;
  const closingMonths = [...closings.FAE, ...closings.AAE].map((c) => c.month);
  const snapshotLatest = [...closingMonths].sort().at(-1) ?? null;
  const latestMonth = total > 0 && (!snapshotLatest || month > snapshotLatest) ? month : snapshotLatest;
  const previous = previousClosing(closingMonths, month);
  const edited = [...closings.FAE, ...closings.AAE]
    .filter((c) => c.month === month)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];

  const runs: Record<AccrualType, EngineRun> = {
    FAE: useRun("FAE", fae.rows, month, fae.state?.vat),
    AAE: useRun("AAE", aae.rows, month, aae.state?.vat),
  };
  const drafts = { FAE: fae, AAE: aae };

  // Origine des FAE : Pennylane (chargé par défaut quand la clôture est vide) et génération Neon.
  const [ledger, setLedger] = useState<LedgerStatus>({ kind: "idle" });
  const [neon, setNeon] = useState<ActiveFaeValidation | null>(null);
  const monthRef = useRef(month);
  monthRef.current = month;
  const autoLoaded = useRef<string | null>(null);
  const neonValidation = fae.state?.faeValidation ?? null;

  useEffect(() => setNeon(neonValidation), [neonValidation]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: l'état Pennylane est propre à chaque mois.
  useEffect(() => setLedger({ kind: "idle" }), [month]);

  async function loadLedger(target: string, previous: Row[] | null) {
    setLedger({ kind: "loading" });
    try {
      const result = await loadFaeFromLedgerAction(target);
      if (monthRef.current !== target) return;
      if (!result.rows.length) {
        setLedger({ kind: "none" });
        return;
      }
      fae.update(result.rows);
      setLedger({ kind: "loaded", count: result.rows.length });
      if (previous?.length) offerUndo(previous);
    } catch (e) {
      if (monthRef.current !== target) return;
      setLedger({ kind: "error", message: localizeMessage(t, e instanceof Error ? e.message : String(e)) });
    }
  }

  function offerUndo(previous: Row[]) {
    toast(t("closing.accruals.source.loadedReplaced"), {
      action: { label: t("closing.accruals.source.undo"), onClick: () => fae.update(previous) },
    });
  }

  // Dès que le brouillon FAE du mois est chargé et vide, les écritures Pennylane de la clôture le remplissent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: déclenché une fois par mois chargé.
  useEffect(() => {
    if (fae.loadedMonth !== month || autoLoaded.current === month) return;
    autoLoaded.current = month;
    if (fae.rows.length > 0) setLedger({ kind: "skipped" });
    else void loadLedger(month, null);
  }, [fae.loadedMonth, month]);

  const loadNeon = () =>
    guarded(async () => {
      const previous = fae.rows;
      const result = await loadFaeFromNeonAction(month);
      setNeon(result.validation);
      if (!result.rows.length) {
        toast.info(t("closing.accruals.source.neonEmpty"));
        return;
      }
      fae.update(result.rows);
      toast.success(t("closing.accruals.source.loadedNeon", { count: result.rows.length }));
      if (previous.length) offerUndo(previous);
    });

  async function changeMonth(next: string) {
    if (next === month) return;
    const settled = await Promise.all([fae.settle(), aae.settle()]);
    if (settled.every(Boolean)) setMonth(next);
  }

  async function guarded(task: () => Promise<void>) {
    setBusy(true);
    setActionError("");
    try {
      await task();
    } catch (e) {
      setActionError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  const carry = (from: string) =>
    guarded(async () => {
      const [faeFrom, aaeFrom] = await Promise.all([cutoffState("FAE", from), cutoffState("AAE", from)]);
      if (faeFrom.rows.length) fae.update(faeFrom.rows);
      if (aaeFrom.rows.length) aae.update(aaeFrom.rows);
      toast.success(
        t("closing.accruals.carried", {
          count: faeFrom.rows.length + aaeFrom.rows.length,
          month: f.month(from, true),
        }),
      );
    });

  function addRow(type: AccrualType) {
    drafts[type].update((current) => [...current, engines[type].newRow()]);
    if (filter !== "all" && filter !== type) setFilter("all");
  }

  function removeRow(type: AccrualType, index: number) {
    const removed = drafts[type].rows[index];
    drafts[type].update((current) => current.filter((_, i) => i !== index));
    toast(t("closing.toast.removed", { type }), {
      action: {
        label: t("closing.toast.undo"),
        onClick: () =>
          drafts[type].update((current) => [...current.slice(0, index), removed, ...current.slice(index)]),
      },
    });
  }

  const exportBook = (type: AccrualType, variant: ExportVariant) =>
    guarded(async () => {
      const run = runs[type];
      downloadWorkbook(
        await engines[type].exportWorkbook({
          computed: run.computed,
          statuses: run.validation.statuses,
          journal: run.journal,
          variant,
          context: { month, closingDate: lastDay(month), vat: drafts[type].state?.vat },
          customColumns: [],
        }),
        `${type}-${month}${variant === "input" ? "-saisie" : ""}.xlsx`,
      );
    });

  const simulate = () =>
    guarded(async () => {
      if (!(await aae.settle())) return;
      const result = await simulateCutoff("AAE", month);
      toast.success(t("toast.simulation", { count: result.lines }));
    });

  const items = (() => {
    const build = (type: AccrualType): GridItem[] =>
      drafts[type].rows.map((row, index) => ({
        id: `${type}-${index}`,
        type,
        engine: engines[type],
        row,
        computed: runs[type].computed[index] ?? row,
        status: runs[type].validation.statuses[index] ?? "vide",
        onEdit: (key, value) =>
          drafts[type].update((current) => current.map((r, i) => (i === index ? { ...r, [key]: value } : r))),
        onDelete: () => removeRow(type, index),
      }));
    return [...(filter === "AAE" ? [] : build("FAE")), ...(filter === "FAE" ? [] : build("AAE"))];
  })();

  const net = new D(totalOf(runs.FAE, "ht")).minus(new D(totalOf(runs.AAE, "ht")));
  const errors = [fae.error, aae.error, actionError, runs.FAE.calculationError, runs.AAE.calculationError]
    .filter(Boolean)
    .filter((message, index, all) => all.indexOf(message) === index);
  const faeHint = runs.FAE.hintKey ?? ((fae.state?.revision ?? 0) === 0 ? "saveFirst" : null);

  // Date de facturation prévisionnelle renseignée : la génération Power BI est l'action principale,
  // la mise à jour Pennylane passe au second plan (mais reste disponible).
  const powerBiFirst = hasForecastInvoiceDate(fae.rows);
  const entryTab = {
    id: "entry",
    label: t("closing.steps.entryFae"),
    content: (
      <EntryPanel
        type="FAE"
        month={month}
        dirty={fae.dirty}
        canGenerate={runs.FAE.canGenerate && (fae.state?.revision ?? 0) > 0}
        generateHint={faeHint ? t(`hints.${faeHint}`) : null}
        secondary={powerBiFirst}
      />
    ),
  };
  const powerBiTab = {
    id: "powerbi",
    label: t("closing.steps.powerBi"),
    content: fae.state ? (
      <FaeAccrualsCard
        key={`accruals-${month}`}
        month={month}
        current={fae.state.faeValidation}
        primary={powerBiFirst}
        onCurrentChange={setNeon}
      />
    ) : (
      <p className="text-sm text-muted-foreground">{t("page.loading")}</p>
    ),
  };

  return (
    <section className="space-y-4" aria-labelledby="accruals-title">
      <SectionHeader
        step="1"
        title={<span id="accruals-title">{t("closing.accruals.title")}</span>}
        subtitle={t("closing.accruals.subtitle")}
        month={month}
        latestMonth={latestMonth}
        disabled={busy}
        onChange={changeMonth}
        status={combineStatus(fae.status, aae.status)}
        savedAt={fae.savedAt ?? aae.savedAt}
        summary={
          edited
            ? t("closing.hero.editedBy", {
                user: edited.updatedBy,
                date: f.date(edited.updatedAt.slice(0, 10)),
              })
            : null
        }
      />

      {errors.length > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg bg-danger-tint px-4 py-3 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1">{errors.join(" · ")}</span>
          {(fae.status === "error" || aae.status === "error") && (
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              {t("closing.reload")}
            </Button>
          )}
        </div>
      )}

      <Card size="sm" className="gap-0 overflow-hidden py-0">
        <StatStrip
          stats={[
            {
              label: t("closing.accruals.kpi.fae", { count: fae.rows.length }),
              value: f.money(totalOf(runs.FAE, "ht")),
              context: t("closing.accruals.kpi.context", {
                vat: f.money(totalOf(runs.FAE, "vat")),
                ttc: f.money(totalOf(runs.FAE, "ttc")),
              }),
            },
            {
              label: t("closing.accruals.kpi.aae", { count: aae.rows.length }),
              value: f.money(totalOf(runs.AAE, "ht")),
              context: t("closing.accruals.kpi.context", {
                vat: f.money(totalOf(runs.AAE, "vat")),
                ttc: f.money(totalOf(runs.AAE, "ttc")),
              }),
            },
            {
              label: t("closing.accruals.kpi.net"),
              value: f.money(net.toFixed(2)),
              context: t("closing.accruals.kpi.netContext"),
              tone: net.isNegative() ? "negative" : "brand",
            },
          ]}
        />

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
          <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
            <TabsList aria-label={t("closing.accruals.filter")}>
              {(["all", "FAE", "AAE"] as const).map((value) => (
                <TabsTrigger key={value} value={value} className="px-3">
                  {value === "all" ? t("closing.accruals.all") : value}
                  <span className="figure text-xs text-muted-foreground">
                    {value === "all" ? total : drafts[value].rows.length}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => addRow("FAE")}>
              <Plus strokeWidth={1.8} />
              {t("closing.accruals.addFae")}
            </Button>
            <Button variant="outline" size="sm" disabled={busy || loading} onClick={() => addRow("AAE")}>
              <Plus strokeWidth={1.8} />
              {t("closing.accruals.addAae")}
            </Button>
            <ExportMenu runs={runs} busy={busy || dirty} onExport={exportBook} onSimulate={simulate} />
          </div>
        </div>

        <FaeSourceBar
          month={month}
          ledger={ledger}
          neon={neon}
          busy={busy || loading || ledger.kind === "loading"}
          onReloadPennylane={() => void loadLedger(month, fae.rows)}
          onLoadNeon={loadNeon}
        />

        {loading || ledger.kind === "loading" ? (
          <p className="border-t border-border p-12 text-center text-muted-foreground">{t("page.loading")}</p>
        ) : total === 0 ? (
          <EmptyState
            icon={<ReceiptText className="size-5" strokeWidth={1.8} />}
            title={t("closing.accruals.emptyTitle", { date: f.date(lastDay(month)) })}
            body={
              neon
                ? t("closing.accruals.emptyHint")
                : previous
                  ? t("closing.accruals.emptyWithPrevious", {
                      date: f.date(lastDay(month)),
                      previous: f.month(previous, true),
                    })
                  : t("closing.accruals.empty", { date: f.date(lastDay(month)) })
            }
          >
            {neon && (
              <Button disabled={busy} onClick={loadNeon}>
                <Database strokeWidth={1.8} />
                {t("closing.accruals.source.loadNeon")}
              </Button>
            )}
            {previous && (
              <Button variant={neon ? "outline" : "default"} disabled={busy} onClick={() => carry(previous)}>
                <History strokeWidth={1.8} />
                {t("closing.accruals.carry", { month: f.month(previous, true) })}
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={() => addRow("FAE")}>
              <Plus strokeWidth={1.8} />
              {t("closing.accruals.startBlank")}
            </Button>
          </EmptyState>
        ) : (
          <div className="border-t border-border">
            <CompactGrid items={items} columns={COLUMNS} disabled={busy} />
          </div>
        )}

        <ChecksBar
          runs={[
            { type: "FAE", lines: fae.rows.length, run: runs.FAE },
            { type: "AAE", lines: aae.rows.length, run: runs.AAE },
          ]}
        />
      </Card>

      <WorkflowCard
        title={t("closing.steps.title")}
        defaultTab={powerBiFirst ? "powerbi" : "entry"}
        tabs={[
          ...(powerBiFirst ? [powerBiTab] : []),
          entryTab,
          ...(powerBiFirst ? [] : [powerBiTab]),
          {
            id: "preview",
            label: t("closing.steps.preview"),
            content: (
              <div className="space-y-6">
                <JournalPreview type="FAE" run={runs.FAE} />
                <JournalPreview type="AAE" run={runs.AAE} />
              </div>
            ),
          },
          {
            id: "ledger",
            label: t("closing.steps.ledger"),
            content: (
              <FaePanel
                key={month}
                month={month}
                hasRows={fae.rows.length > 0}
                disabled={busy || dirty || !fae.state}
                onStart={(rows: Row[]) => fae.update(rows)}
                onClear={() => fae.update([engines.FAE.newRow()])}
              />
            ),
          },
        ]}
      />
    </section>
  );
}

function useRun(type: AccrualType, rows: Row[], month: string, vat: VatReferential | undefined) {
  const t = useTranslations("cutoff");
  return useMemo(
    () => runEngine(engines[type], rows, { month, closingDate: lastDay(month), vat }, t),
    [type, rows, month, vat, t],
  );
}

function ExportMenu({
  runs,
  busy,
  onExport,
  onSimulate,
}: {
  runs: Record<AccrualType, EngineRun>;
  busy: boolean;
  onExport: (type: AccrualType, variant: ExportVariant) => void;
  onSimulate: () => void;
}) {
  const t = useTranslations("cutoff");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="sm">
            <Download strokeWidth={1.8} />
            {t("closing.export")}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-64">
        {(["FAE", "AAE"] as const).map((type, n) => (
          <div key={type}>
            {n > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                <Badge variant={type === "AAE" ? "warning" : "brand"}>{type}</Badge>
              </DropdownMenuLabel>
              <DropdownMenuItem onClick={() => onExport(type, "input")}>
                <FileSpreadsheet className="size-4" strokeWidth={1.8} />
                {t("lines.exportInput")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={busy || !runs[type].canGenerate}
                onClick={() => onExport(type, "both")}
              >
                <Download className="size-4" strokeWidth={1.8} />
                {t("lines.exportEntry")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </div>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={busy || !runs.AAE.canGenerate} onClick={onSimulate}>
          {t("closing.simulateAae")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
