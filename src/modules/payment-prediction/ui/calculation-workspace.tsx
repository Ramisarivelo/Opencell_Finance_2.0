"use client";

import { Calculator, CalendarDays, Download, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { type IsoMonth, lastDay } from "@/lib/core/dates";
import { downloadWorkbook } from "@/lib/excel/workbook";
import type { PaymentDelayMethod } from "../calculation";
import { type PaymentDelayClientReport, PaymentDelayClientReportSchema } from "../client-report";
import { buildClientReportWorkbook } from "../export/client-report-workbook";

const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

function closingDateForMonth(month: string) {
  return monthPattern.test(month) ? lastDay(month as IsoMonth) : null;
}

export function ClientCalculationWorkspace({
  canCalculate,
  initialMonth,
}: {
  canCalculate: boolean;
  initialMonth: string;
}) {
  const t = useTranslations("prediction.quick");
  const pageT = useTranslations("prediction");
  const f = useFormat();
  const id = useId();
  const [month, setMonth] = useState(initialMonth);
  const [report, setReport] = useState<PaymentDelayClientReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const closingDate = closingDateForMonth(month);

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCalculate || !closingDate || busy) {
      if (!closingDate) setError(t("invalidMonth"));
      return;
    }
    setBusy(true);
    setError("");
    setReport(null);
    try {
      const response = await fetch("/api/prediction/calculate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ closingDate }),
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
            <Label htmlFor={`${id}-month`}>{t("closingDate")}</Label>
            <Input
              id={`${id}-month`}
              type="month"
              min="2000-01"
              max="2100-12"
              required
              disabled={busy}
              value={month}
              aria-describedby={`${id}-month-hint`}
              onChange={(event) => {
                setMonth(event.target.value);
                setReport(null);
                setError("");
              }}
              className="max-w-xs [color-scheme:light] dark:[color-scheme:dark]"
            />
            <p id={`${id}-month-hint`} className="text-xs text-muted-foreground">
              {t("monthHint")}
            </p>
            {closingDate && <p className="figure text-sm text-ink">{f.date(closingDate)}</p>}
          </div>
          <Button type="submit" disabled={!canCalculate || !closingDate || busy} className="w-full md:w-auto">
            {busy ? (
              <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
            ) : (
              <Calculator aria-hidden />
            )}
            {t(busy ? "calculating" : "calculate")}
          </Button>
        </form>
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
        <div className="max-h-[65vh] overflow-auto rounded-md border">
          <Table className="min-w-[900px]" aria-label={t("tableAria")}>
            <TableCaption className="sr-only">{t("tableCaption")}</TableCaption>
            <TableHeader className="sticky top-0 z-10">
              <TableRow>
                <TableHead>{t("columns.client")}</TableHead>
                <TableHead>{t("columns.category")}</TableHead>
                <TableHead className="text-right">{t("columns.delay")}</TableHead>
                <TableHead className="text-right">{t("columns.lower")}</TableHead>
                <TableHead className="text-right">{t("columns.upper")}</TableHead>
                <TableHead>{t("columns.method")}</TableHead>
                <TableHead className="text-right">{t("columns.payments")}</TableHead>
                <TableHead>{t("columns.reason")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.rows.map((row) => (
                <TableRow key={`${row.clientId}\u0000${row.category ?? ""}`}>
                  <TableCell className="font-medium text-ink">{row.clientLabel}</TableCell>
                  <TableCell>{row.category ?? t("emptyValue")}</TableCell>
                  <TableCell className="figure text-right">{f.number(row.delayDays, 1)}</TableCell>
                  <TableCell className="figure text-right">{f.number(row.lowerDays, 1)}</TableCell>
                  <TableCell className="figure text-right">{f.number(row.upperDays, 1)}</TableCell>
                  <TableCell>{methods[row.method]}</TableCell>
                  <TableCell className="figure text-right">{f.number(row.paymentCount, 0)}</TableCell>
                  <TableCell className="max-w-80 whitespace-normal text-muted-foreground">
                    {row.reason ?? t("emptyValue")}
                  </TableCell>
                </TableRow>
              ))}
              {report.rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                    {t("noRows")}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-muted-foreground">{t("tableCaption")}</p>
      </section>
    </div>
  );
}
