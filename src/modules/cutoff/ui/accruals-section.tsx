"use client";
import { Download, FileSpreadsheet, History, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { KpiCard } from "@/components/shell/kpi-card";
import { SectionTitle } from "@/components/shell/page-header";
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
import { type ClosingSummary, cutoffState, simulateCutoff } from "../actions";
import type { ExportVariant } from "../core/excel-export";
import type { ActionCode, Row } from "../core/types";
import type { VatReferential } from "../core/vat";
import { engines } from "../engines";
import { ChecksBar, JournalPreview } from "./checks";
import { ClosingHero } from "./closing-hero";
import { CompactGrid, type GridColumn, type GridItem } from "./compact-grid";
import { Disclosure } from "./disclosure";
import { EntryPanel } from "./entry-panel";
import { FaeAccrualsCard } from "./fae-accruals";
import { FaePanel } from "./fae-panel";
import { localizeMessage } from "./localize";
import { type EngineRun, runEngine } from "./run-engine";
import { combineStatus, previousClosing, totalOf } from "./section-helpers";
import { useCutoffDraft } from "./use-cutoff-draft";

type AccrualType = "FAE" | "AAE";
type Filter = "all" | AccrualType;

/** Colonnes affichées : tout tient dans le cadre, le reste est dans le détail de la ligne. */
const COLUMNS: GridColumn[] = [
  { id: "client", keys: ["Client"], width: "14%" },
  { id: "label", keys: ["Libellé facture"] },
  { id: "period", keys: ["Date début", "Date fin"], labelKey: "closing.grid.period", width: "11%" },
  { id: "ht", keys: ["Montant HT"], width: "11%" },
  { id: "vatRate", keys: ["TVA %"], width: "7%" },
  { id: "ttc", keys: ["TTC"], width: "10%" },
  { id: "analytic", keys: ["Code analytique"], width: "11%", collapseBelow: "xl" },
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
  const snapshotLatest = closingMonths.sort().at(-1) ?? null;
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

  const net = new D(totalOf(runs.FAE, "ht") || 0).minus(new D(totalOf(runs.AAE, "ht") || 0));
  const errors = [fae.error, aae.error, actionError, runs.FAE.calculationError, runs.AAE.calculationError]
    .filter(Boolean)
    .filter((message, index, all) => all.indexOf(message) === index);
  const faeHint = runs.FAE.hintKey ?? ((fae.state?.revision ?? 0) === 0 ? "saveFirst" : null);

  return (
    <Card size="sm" className="gap-0 py-0">
      <ClosingHero
        eyebrow={
          <>
            {t("closing.accruals.title")}
            <span className="ml-2 font-normal normal-case tracking-normal text-muted-foreground">
              {t("closing.accruals.subtitle")}
            </span>
          </>
        }
        month={month}
        latestMonth={latestMonth}
        disabled={busy}
        onChange={changeMonth}
        status={combineStatus(fae.status, aae.status)}
        savedAt={fae.savedAt ?? aae.savedAt}
        summary={
          total > 0 || edited ? (
            <>
              {t("closing.accruals.counts", { fae: fae.rows.length, aae: aae.rows.length })}
              {edited &&
                ` · ${t("closing.hero.editedBy", { user: edited.updatedBy, date: f.date(edited.updatedAt.slice(0, 10)) })}`}
            </>
          ) : null
        }
      />

      {errors.length > 0 && (
        <div
          role="alert"
          className="mx-4 mb-3 flex flex-wrap items-center gap-3 rounded-md bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span className="min-w-0 flex-1">{errors.join(" · ")}</span>
          {(fae.status === "error" || aae.status === "error") && (
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              {t("closing.reload")}
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-3 px-4 pb-4 md:grid-cols-3">
        <KpiCard
          label={t("closing.accruals.kpi.fae", { count: fae.rows.length })}
          value={f.money(totalOf(runs.FAE, "ht"))}
          context={t("closing.accruals.kpi.context", {
            vat: f.money(totalOf(runs.FAE, "vat")),
            ttc: f.money(totalOf(runs.FAE, "ttc")),
          })}
        />
        <KpiCard
          label={t("closing.accruals.kpi.aae", { count: aae.rows.length })}
          value={f.money(totalOf(runs.AAE, "ht"))}
          context={t("closing.accruals.kpi.context", {
            vat: f.money(totalOf(runs.AAE, "vat")),
            ttc: f.money(totalOf(runs.AAE, "ttc")),
          })}
        />
        <KpiCard
          label={t("closing.accruals.kpi.net")}
          value={f.money(net.toFixed(2))}
          context={t("closing.accruals.kpi.netContext")}
          tone={net.isNegative() ? "negative" : "neutral"}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <SectionTitle>{t("closing.accruals.lines")}</SectionTitle>
          <Tabs value={filter} onValueChange={(value) => setFilter(value as Filter)}>
            <TabsList aria-label={t("closing.accruals.filter")}>
              <TabsTrigger value="all">
                {t("closing.accruals.all")} <span className="figure ml-1">{total}</span>
              </TabsTrigger>
              <TabsTrigger value="FAE">
                FAE <span className="figure ml-1">{fae.rows.length}</span>
              </TabsTrigger>
              <TabsTrigger value="AAE">
                AAE <span className="figure ml-1">{aae.rows.length}</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={busy || loading} onClick={() => addRow("FAE")}>
            <Plus strokeWidth={1.8} />
            FAE
          </Button>
          <Button variant="outline" disabled={busy || loading} onClick={() => addRow("AAE")}>
            <Plus strokeWidth={1.8} />
            AAE
          </Button>
          <ExportMenu runs={runs} busy={busy || dirty} onExport={exportBook} onSimulate={simulate} />
        </div>
      </div>

      {loading ? (
        <p className="p-10 text-center text-muted-foreground">{t("page.loading")}</p>
      ) : total === 0 ? (
        <div className="space-y-4 border-t border-border p-10 text-center">
          <p className="text-muted-foreground">
            {previous
              ? t("closing.accruals.emptyWithPrevious", {
                  date: f.date(lastDay(month)),
                  previous: f.month(previous, true),
                })
              : t("closing.accruals.empty", { date: f.date(lastDay(month)) })}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {previous && (
              <Button disabled={busy} onClick={() => carry(previous)}>
                <History strokeWidth={1.8} />
                {t("closing.accruals.carry", { month: f.month(previous, true) })}
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={() => addRow("FAE")}>
              <Plus strokeWidth={1.8} />
              {t("closing.accruals.startBlank")}
            </Button>
          </div>
        </div>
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
      <Disclosure
        title={t("closing.steps.entryFae")}
        hint={t("closing.steps.entryFaeHint")}
        badge={<Badge variant="secondary">FAE</Badge>}
      >
        <EntryPanel
          type="FAE"
          month={month}
          dirty={fae.dirty}
          canGenerate={runs.FAE.canGenerate && (fae.state?.revision ?? 0) > 0}
          generateHint={faeHint ? t(`hints.${faeHint}`) : null}
        />
      </Disclosure>
      <Disclosure title={t("closing.steps.powerBi")} hint={t("closing.steps.powerBiHint")}>
        {fae.state && (
          <FaeAccrualsCard key={`accruals-${month}`} month={month} current={fae.state.faeValidation} />
        )}
      </Disclosure>
      <Disclosure title={t("closing.steps.preview")} hint={t("closing.steps.previewHint")}>
        <div className="space-y-6">
          <JournalPreview type="FAE" run={runs.FAE} />
          <JournalPreview type="AAE" run={runs.AAE} />
        </div>
      </Disclosure>
      <Disclosure
        title={t("closing.steps.ledger")}
        hint={t("closing.steps.ledgerHint")}
        defaultOpen={!loading && total === 0 && !previous}
      >
        <FaePanel
          key={month}
          month={month}
          hasRows={fae.rows.length > 0}
          disabled={busy || dirty || !fae.state}
          onStart={(rows: Row[]) => fae.update(rows)}
          onClear={() => fae.update([engines.FAE.newRow()])}
        />
      </Disclosure>
    </Card>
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
          <Button variant="outline">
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
              <DropdownMenuLabel className="text-xs text-muted-foreground">{type}</DropdownMenuLabel>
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
