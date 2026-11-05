"use client";

import { Calculator, CalendarDays, Download, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import type { PaymentDelayMethod } from "../calculation";
import { type PaymentDelayClientReport, PaymentDelayClientReportSchema } from "../client-report";
import { buildClientReportWorkbook } from "../export/client-report-workbook";

export function ClientCalculationWorkspace({ canCalculate }: { canCalculate: boolean }) {
  const t = useTranslations("prediction.quick");
  const pageT = useTranslations("prediction");
  const f = useFormat();
  const id = useId();
  const [report, setReport] = useState<PaymentDelayClientReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCalculate || busy) return;
    setBusy(true);
    setError("");
    setReport(null);
    try {
      // Pas de date : le serveur s'arrête à la dernière facture ou au dernier paiement réel.
      const response = await fetch("/api/prediction/calculate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
            ? payload.error
            : t("requestError");
        setError(message);
        return;
      }
      const parsed = PaymentDelayClientReportSchema.safeParse(payload);
      if (!parsed.success) {
        setError(t("invalidResponse"));
        return;
      }
      setReport(parsed.data);
    } catch {
      setError(t("requestError"));
    } finally {
      setBusy(false);
    }
  }

  async function exportReport() {
    if (!report || exporting) return;
    setExporting(true);
    setError("");
    try {
      const workbook = await buildClientReportWorkbook(report.rows, {
        sheetName: t("tableTitle"),
        empty: t("emptyValue"),
        columns: {
          client: t("columns.client"),
          category: t("columns.category"),
          delay: t("columns.delay"),
          lower: t("columns.lower"),
          upper: t("columns.upper"),
          method: t("columns.method"),
          payments: t("columns.payments"),
          reason: t("columns.reason"),
        },
        methods: methodLabels(t),
      });
      await downloadWorkbook(workbook, `delais-paiement-${report.closingDate}.xlsx`);
    } catch {
      setError(t("exportError"));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-5" data-testid="prediction-calculation-workspace">
      <PageHeader
        title={pageT("title")}
        description={pageT("description")}
        eyebrow={pageT("eyebrow")}
        actions={<Badge variant="outline">{t("notPublished")}</Badge>}
      />
      <section className="glass space-y-4 p-4 md:p-6" aria-labelledby={`${id}-closing-title`}>
        <div className="flex items-center gap-2">
          <CalendarDays className="size-4 text-brand-text" aria-hidden />
          <SectionTitle>
            <span id={`${id}-closing-title`}>{t("closingDate")}</span>
          </SectionTitle>
        </div>
        <form onSubmit={calculate} className="grid items-end gap-3 md:grid-cols-[minmax(14rem,1fr)_auto]">
          <div className="space-y-2">
            <p className="max-w-3xl text-sm text-muted-foreground">{t("autoHint")}</p>
            {report && (
              <p className="figure text-sm text-ink">{t("asOf", { date: f.date(report.closingDate) })}</p>
            )}
          </div>
          <Button type="submit" disabled={!canCalculate || busy} className="w-full md:w-auto">
            {busy ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <Calculator aria-hidden />
            )}
            {t(busy ? "calculating" : "calculate")}
          </Button>
        </form>
        <details className="text-sm">
          <summary className="cursor-pointer text-brand-text">{t("howTitle")}</summary>
          <p className="mt-2 max-w-3xl text-muted-foreground">{t("howBody")}</p>
        </details>
        {!canCalculate && <p className="text-sm text-info">{t("readOnly")}</p>}
        {error && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-danger-tint px-3 py-2 text-sm text-destructive"
          >
            {error}
          </p>
        )}
      </section>
      {report && <CalculationReportView report={report} exporting={exporting} onExport={exportReport} />}
    </div>
  );
}

function methodLabels(t: ReturnType<typeof useTranslations<"prediction.quick">>) {
  return {
    CLIENT_MEDIAN: t("methods.CLIENT_MEDIAN"),
    COX: t("methods.COX"),
    CATEGORY_MEDIAN: t("methods.CATEGORY_MEDIAN"),
    GLOBAL_MEDIAN: t("methods.GLOBAL_MEDIAN"),
  } satisfies Record<PaymentDelayMethod, string>;
}

export function CalculationReportView({
  report,
  exporting,
  onExport,
}: {
  report: PaymentDelayClientReport;
  exporting: boolean;
  onExport: () => void;
}) {
  const t = useTranslations("prediction.quick");
  const f = useFormat();
  const methods = methodLabels(t);
  const counts = report.summary.methodCounts;
  const globalMedian = report.summary.globalMedianDelayDays;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-3">
        <KpiCard
          label={t("clientsCovered")}
          value={f.number(report.summary.clientsCovered, 0)}
          context={t("coveredContext", { events: f.number(report.summary.uniqueEvents, 0) })}
        />
        <KpiCard
          label={t("methodDistribution")}
          value={`${f.number(counts.CLIENT_MEDIAN, 0)} · ${f.number(counts.COX, 0)} · ${f.number(counts.CATEGORY_MEDIAN, 0)} · ${f.number(counts.GLOBAL_MEDIAN, 0)}`}
          context={t("methodContext", {
            client: methods.CLIENT_MEDIAN,
            cox: methods.COX,
            category: methods.CATEGORY_MEDIAN,
            global: methods.GLOBAL_MEDIAN,
          })}
        />
        <KpiCard
          label={t("globalMedian")}
          value={globalMedian === null ? t("emptyValue") : `${f.number(globalMedian, 1)} ${t("daysUnit")}`}
          context={t("globalMedianContext", { events: f.number(report.summary.uniqueEvents, 0) })}
        />
      </div>

      <section className="glass space-y-3 p-4 md:p-6" aria-labelledby="prediction-client-report-title">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionTitle>
            <span id="prediction-client-report-title">{t("tableTitle")}</span>
          </SectionTitle>
          <Button type="button" variant="outline" onClick={onExport} disabled={exporting}>
            {exporting ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <Download aria-hidden />
            )}
            {t(exporting ? "exporting" : "export")}
          </Button>
        </div>
        {/* Client et catégorie, bornes basse et haute, méthode et paiements : regroupés pour tenir sans défilement. */}
        <Table maxHeight="65vh" aria-label={t("tableAria")}>
          <TableCaption className="sr-only">{t("tableCaption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>
                {t("columns.client")}
                <span className="block font-normal">{t("columns.category")}</span>
              </TableHead>
              <TableHead className="text-right">{t("columns.delay")}</TableHead>
              <TableHead className="text-right">
                {t("columns.lower")} – {t("columns.upper")}
              </TableHead>
              <TableHead>
                {t("columns.method")}
                <span className="block font-normal">{t("columns.payments")}</span>
              </TableHead>
              <TableHead className="hidden lg:table-cell">{t("columns.reason")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.map((row) => (
              <TableRow key={`${row.clientId}\u0000${row.category ?? ""}`}>
                <TableCell>
                  <span className="block font-medium text-ink">{row.clientLabel}</span>
                  <span className="block text-xs text-muted-foreground">
                    {row.category ?? t("emptyValue")}
                  </span>
                </TableCell>
                <TableCell className="figure text-right">{f.number(row.delayDays, 1)}</TableCell>
                <TableCell className="figure text-right text-muted-foreground">
                  {f.number(row.lowerDays, 1)} – {f.number(row.upperDays, 1)}
                </TableCell>
                <TableCell>
                  <span className="block">{methods[row.method]}</span>
                  <span className="figure block text-xs text-muted-foreground">
                    {f.number(row.paymentCount, 0)}
                  </span>
                </TableCell>
                <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                  {row.reason ?? t("emptyValue")}
                </TableCell>
              </TableRow>
            ))}
            {report.rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  {t("noRows")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <p className="text-xs text-muted-foreground">{t("tableCaption")}</p>
      </section>
    </div>
  );
}
