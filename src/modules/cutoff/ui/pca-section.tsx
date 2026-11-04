"use client";
import { CalendarClock, CloudDownload, Download, FileSpreadsheet, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useFormat } from "@/i18n/use-format";
import { lastDay } from "@/lib/core/dates";
import { downloadWorkbook } from "@/lib/excel/workbook";
import type { ClosingSummary } from "../actions";
import type { ExportVariant } from "../core/excel-export";
import { engines } from "../engines";
import { ChecksBar, JournalPreview } from "./checks";
import { SectionHeader } from "./closing-hero";
import { CompactGrid, type GridColumn, type GridItem } from "./compact-grid";
import { EntryPanel } from "./entry-panel";
import { EmptyState, StatStrip, WorkflowCard } from "./layout";
import { localizeMessage } from "./localize";
import { PcaPanel } from "./pca-panel";
import { runEngine } from "./run-engine";
import { useCutoffDraft } from "./use-cutoff-draft";

const COLUMNS: GridColumn[] = [
  { id: "client", keys: ["Client"], width: "17%" },
  { id: "invoice", keys: ["N° facture"], width: "13%" },
  { id: "period", keys: ["Date début", "Date fin"], labelKey: "closing.grid.period", width: "12%" },
  { id: "ht", keys: ["Montant HT"], width: "11%" },
  { id: "prorata", keys: ["Jours", "Prorata"], labelKey: "closing.grid.prorata", width: "9%" },
  { id: "pl", keys: ["CA P/L"], width: "11%" },
  { id: "pca", keys: ["PCA bilan"], width: "11%" },
  { id: "analytic", keys: ["Code analytique"], collapseBelow: "xl" },
];

/**
 * Deferred revenue (PCA) : les produits constatés d'avance d'une clôture. S'ouvre sur le dernier
 * PCA enregistré ; l'extraction des factures Pennylane met les lignes à jour.
 */
export function PcaSection({ initialMonth, closings }: { initialMonth: string; closings: ClosingSummary[] }) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const [month, setMonth] = useState(initialMonth);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const pca = useCutoffDraft("PCA", month);

  const total = pca.rows.length;
  const snapshotLatest = closings[0]?.month ?? null;
  const latestMonth = total > 0 && (!snapshotLatest || month > snapshotLatest) ? month : snapshotLatest;
  const edited = closings.find((c) => c.month === month);
  const run = useMemo(
    () => runEngine(engines.PCA, pca.rows, { month, closingDate: lastDay(month) }, t),
    [pca.rows, month, t],
  );

  async function changeMonth(next: string) {
    if (next !== month && (await pca.settle())) setMonth(next);
  }

  async function exportBook(variant: ExportVariant) {
    setBusy(true);
    setActionError("");
    try {
      downloadWorkbook(
        await engines.PCA.exportWorkbook({
          computed: run.computed,
          statuses: run.validation.statuses,
          journal: run.journal,
          variant,
          context: { month, closingDate: lastDay(month) },
          customColumns: [],
        }),
        `PCA-${month}${variant === "input" ? "-saisie" : ""}.xlsx`,
      );
    } catch (e) {
      setActionError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  function removeRow(index: number) {
    const removed = pca.rows[index];
    pca.update((current) => current.filter((_, i) => i !== index));
    toast(t("closing.toast.removed", { type: "PCA" }), {
      action: {
        label: t("closing.toast.undo"),
        onClick: () =>
          pca.update((current) => [...current.slice(0, index), removed, ...current.slice(index)]),
      },
    });
  }

  const items: GridItem[] = pca.rows.map((row, index) => ({
    id: `PCA-${index}`,
    engine: engines.PCA,
    row,
    computed: run.computed[index] ?? row,
    status: run.validation.statuses[index] ?? "vide",
    onEdit: (key, value) =>
      pca.update((current) => current.map((r, i) => (i === index ? { ...r, [key]: value } : r))),
    onDelete: () => removeRow(index),
  }));
  const totalOf = (key: string) => run.totals.items.find((i) => i.key === key)?.value || "0";
  const errors = [pca.error, actionError, run.calculationError].filter(Boolean);
  const hint = run.hintKey ?? ((pca.state?.revision ?? 0) === 0 ? "saveFirst" : null);
  const extraction = (
    <PcaPanel
      key={month}
      month={month}
      disabled={busy || pca.dirty || !pca.state}
      onExtracted={(extracted) => pca.update(extracted)}
    />
  );

  return (
    <section className="space-y-4" aria-labelledby="pca-title">
      <SectionHeader
        step="2"
        title={<span id="pca-title">{t("closing.pca.title")}</span>}
        subtitle={t("closing.pca.subtitle")}
        month={month}
        latestMonth={latestMonth}
        disabled={busy}
        onChange={changeMonth}
        status={pca.status}
        savedAt={pca.savedAt}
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
          {pca.status === "error" && (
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
              label: t("closing.pca.kpi.ht", { count: total }),
              value: f.money(totalOf("ht")),
            },
            { label: t("totals.ca"), value: f.money(totalOf("ca")), context: t("closing.pca.kpi.caContext") },
            {
              label: t("totals.pca"),
              value: f.money(totalOf("pca")),
              tone: "brand",
              context:
                total > 0 ? (
                  <span className={run.totals.coherent ? "text-success" : "text-destructive"}>
                    {t(run.totals.coherent ? "closing.pca.kpi.coherent" : "closing.pca.kpi.incoherent")}
                  </span>
                ) : (
                  t("closing.pca.kpi.pcaContext")
                ),
            },
          ]}
        />

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            {t("closing.accruals.lines")}
            <Badge variant="secondary" className="figure">
              {total}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy || pca.loading}
              onClick={() => pca.update((current) => [...current, engines.PCA.newRow()])}
            >
              <Plus strokeWidth={1.8} />
              {t("lines.add")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="outline" size="sm">
                    <Download strokeWidth={1.8} />
                    {t("closing.export")}
                  </Button>
                }
              />
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onClick={() => exportBook("input")}>
                  <FileSpreadsheet className="size-4" strokeWidth={1.8} />
                  {t("lines.exportInput")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={busy || pca.dirty || !run.canGenerate}
                  onClick={() => exportBook("both")}
                >
                  <Download className="size-4" strokeWidth={1.8} />
                  {t("lines.exportEntry")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {pca.loading ? (
          <p className="border-t border-border p-12 text-center text-muted-foreground">{t("page.loading")}</p>
        ) : total === 0 ? (
          <>
            <EmptyState
              icon={<CalendarClock className="size-5" strokeWidth={1.8} />}
              title={t("closing.pca.emptyTitle", { date: f.date(lastDay(month)) })}
              body={t("closing.pca.empty", { date: f.date(lastDay(month)) })}
            />
            <div className="border-t border-border p-5">{extraction}</div>
          </>
        ) : (
          <div className="border-t border-border">
            <CompactGrid items={items} columns={COLUMNS} disabled={busy} />
          </div>
        )}

        <ChecksBar runs={[{ type: "PCA", lines: total, run }]} />
      </Card>

      <WorkflowCard
        title={t("closing.steps.title")}
        tabs={[
          ...(total > 0
            ? [
                {
                  id: "extract",
                  label: (
                    <>
                      <CloudDownload strokeWidth={1.8} />
                      {t("closing.steps.extract")}
                    </>
                  ),
                  content: extraction,
                },
              ]
            : []),
          {
            id: "entry",
            label: t("closing.steps.entryPca"),
            content: (
              <EntryPanel
                type="PCA"
                month={month}
                dirty={pca.dirty}
                canGenerate={run.canGenerate && (pca.state?.revision ?? 0) > 0}
                generateHint={hint ? t(`hints.${hint}`) : null}
              />
            ),
          },
          {
            id: "preview",
            label: t("closing.steps.preview"),
            content: <JournalPreview type="PCA" run={run} />,
          },
        ]}
      />
    </section>
  );
}
