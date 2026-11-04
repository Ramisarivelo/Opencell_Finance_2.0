"use client";
import { CloudDownload, Download, FileSpreadsheet, Plus } from "lucide-react";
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
import { ClosingHero } from "./closing-hero";
import { CompactGrid, type GridColumn, type GridItem } from "./compact-grid";
import { Disclosure } from "./disclosure";
import { EntryPanel } from "./entry-panel";
import { localizeMessage } from "./localize";
import { PcaPanel } from "./pca-panel";
import { runEngine } from "./run-engine";
import { useCutoffDraft } from "./use-cutoff-draft";

const COLUMNS: GridColumn[] = [
  { id: "client", keys: ["Client"], width: "16%" },
  { id: "invoice", keys: ["N° facture"], width: "13%" },
  { id: "period", keys: ["Date début", "Date fin"], labelKey: "closing.grid.period", width: "12%" },
  { id: "ht", keys: ["Montant HT"], width: "10%" },
  { id: "prorata", keys: ["Jours", "Prorata"], labelKey: "closing.grid.prorata", width: "9%" },
  { id: "pl", keys: ["CA P/L"], width: "10%" },
  { id: "pca", keys: ["PCA bilan"], width: "10%" },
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

  return (
    <Card size="sm" className="gap-0 py-0">
      <ClosingHero
        eyebrow={
          <>
            {t("closing.pca.title")}
            <span className="ml-2 font-normal normal-case tracking-normal text-muted-foreground">
              {t("closing.pca.subtitle")}
            </span>
          </>
        }
        month={month}
        latestMonth={latestMonth}
        disabled={busy}
        onChange={changeMonth}
        status={pca.status}
        savedAt={pca.savedAt}
        summary={
          total > 0 || edited ? (
            <>
              {t("closing.hero.lines", { count: total })}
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
          {pca.status === "error" && (
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              {t("closing.reload")}
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-3 px-4 pb-4 md:grid-cols-3">
        <KpiCard label={t("totals.ht")} value={f.money(totalOf("ht"))} />
        <KpiCard label={t("totals.ca")} value={f.money(totalOf("ca"))} />
        <KpiCard
          label={t("totals.pca")}
          value={f.money(totalOf("pca"))}
          context={
            total > 0 ? (
              <Badge variant={run.totals.coherent ? "success" : "danger"}>
                {t(`coherence.PCA.${run.totals.coherent ? "ok" : "ko"}`)}
              </Badge>
            ) : undefined
          }
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
        <SectionTitle>
          {t("lines.title", { action: "PCA" })}{" "}
          <span className="figure text-muted-foreground">({total})</span>
        </SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={busy || pca.loading}
            onClick={() => pca.update((current) => [...current, engines.PCA.newRow()])}
          >
            <Plus strokeWidth={1.8} />
            {t("lines.add")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="outline">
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
        <p className="p-10 text-center text-muted-foreground">{t("page.loading")}</p>
      ) : total === 0 ? (
        <p className="border-t border-border p-10 text-center text-muted-foreground">
          {t("closing.pca.empty", { date: f.date(lastDay(month)) })}
        </p>
      ) : (
        <div className="border-t border-border">
          <CompactGrid items={items} columns={COLUMNS} disabled={busy} />
        </div>
      )}

      <ChecksBar runs={[{ type: "PCA", lines: total, run }]} />
      <Disclosure
        title={t("closing.steps.extract")}
        hint={t("closing.steps.extractHint")}
        badge={<CloudDownload className="size-4 text-muted-foreground" strokeWidth={1.8} />}
        defaultOpen={!pca.loading && total === 0}
      >
        <PcaPanel
          key={month}
          month={month}
          disabled={busy || pca.dirty || !pca.state}
          onExtracted={(extracted) => pca.update(extracted)}
        />
      </Disclosure>
      <Disclosure
        title={t("closing.steps.entryPca")}
        hint={t("closing.steps.entryPcaHint")}
        badge={<Badge variant="secondary">PCA</Badge>}
      >
        <EntryPanel
          type="PCA"
          month={month}
          dirty={pca.dirty}
          canGenerate={run.canGenerate && (pca.state?.revision ?? 0) > 0}
          generateHint={hint ? t(`hints.${hint}`) : null}
        />
      </Disclosure>
      <Disclosure title={t("closing.steps.preview")} hint={t("closing.steps.previewHint")}>
        <JournalPreview type="PCA" run={run} />
      </Disclosure>
    </Card>
  );
}
