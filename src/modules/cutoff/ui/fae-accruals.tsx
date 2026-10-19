"use client";
import { DatabaseZap, FileSpreadsheet, RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import { D } from "@/lib/core/money";
import { downloadWorkbook } from "@/lib/excel/workbook";
import type { ActiveFaeValidation, PowerBiAccrual } from "../accruals";
import { type FaeAccrualsProposal, generateFaeAccrualsAction, loadFaeAccrualsAction } from "../actions";
import { type AccrualOverride, resolveAccrualDates } from "../fae/accrual-dates";
import { localizeMessage } from "./localize";

const FLAGS = ["delayGlobal", "delayMissing", "noFactMatch", "vatMissing"] as const;

/**
 * Base Power BI de la FAE : part des accruals Pennylane (lignes FAE du grand livre à la clôture), ajoute la
 * date de facturation (défaut : fin du mois suivant) et la date de paiement prévue (facturation + délai
 * moyen du client), puis écrit la table `fae_accrual` lue par Power BI. Indépendant du brouillon et de
 * l'existence de l'écriture FAE dans Pennylane.
 */
export function FaeAccrualsCard({
  month,
  current: initialCurrent,
}: {
  month: string;
  current: ActiveFaeValidation | null;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<FaeAccrualsProposal | null>(null);
  const [current, setCurrent] = useState(initialCurrent);
  const [invoiceDate, setInvoiceDate] = useState("");
  const [edits, setEdits] = useState<Record<string, AccrualOverride>>({});
  const [confirm, setConfirm] = useState(false);
  const invoiceDateId = useId();

  const lines = useMemo<PowerBiAccrual[]>(
    () =>
      proposal
        ? proposal.accruals.map((accrual) => ({
            ...accrual,
            ...resolveAccrualDates({
              delayDays: accrual.delayDays,
              fallbackInvoiceDate: invoiceDate || proposal.defaultInvoiceDate,
              override: edits[accrual.key],
            }),
          }))
        : [],
    [proposal, invoiceDate, edits],
  );
  const totals = useMemo(() => {
    const sum = (pick: (line: PowerBiAccrual) => string) =>
      lines.reduce((total, line) => total.plus(pick(line)), new D(0)).toFixed(2);
    return {
      ht: sum((l) => l.baseAmountExVat),
      vat: sum((l) => l.amountVat),
      ttc: sum((l) => l.amountIncVat),
    };
  }, [lines]);
  const flagCount = (flag: (typeof FLAGS)[number]) =>
    lines.filter((line) => line.flags.includes(flag)).length;

  async function guarded(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  const load = () =>
    guarded(async () => {
      const next = await loadFaeAccrualsAction(month);
      setProposal(next);
      setInvoiceDate(next.defaultInvoiceDate);
      setEdits({});
      if (!next.accruals.length) toast.info(t("faeAccruals.noneFound", { month: f.month(month, true) }));
    });

  const generate = () =>
    guarded(async () => {
      setConfirm(false);
      const result = await generateFaeAccrualsAction(month, { invoiceDate, overrides: edits });
      setCurrent(result.current);
      toast.success(t("faeValidation.toast", { inserted: result.inserted, superseded: result.superseded }));
    });

  const exportExcel = () =>
    guarded(async () => {
      const { buildAccrualsWorkbook } = await import("../fae/powerbi-export");
      await downloadWorkbook(
        await buildAccrualsWorkbook({ month, accruals: lines }),
        `Accruals-${month}.xlsx`,
      );
    });

  const edit = (key: string, patch: AccrualOverride) =>
    setEdits((previous) => ({ ...previous, [key]: { ...previous[key], ...patch } }));

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("faeValidation.title")}</CardTitle>
        <CardDescription>
          {t.rich("faeValidation.description", {
            month: f.month(month, true),
            code: (chunks) => <code>{chunks}</code>,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {current ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="success">{t("faeValidation.validated")}</Badge>
            <span>
              {t("faeValidation.by", {
                user: current.validatedBy,
                when: new Date(current.validatedAt).toLocaleString(locale === "fr" ? "fr-FR" : "en-GB", {
                  timeZone: "Europe/Paris",
                }),
              })}
            </span>
            <Badge variant="info">{t("faeValidation.rows", { count: current.rows })}</Badge>
            <Badge variant="info">{t("faeValidation.ht", { amount: f.money(current.totalHt) })}</Badge>
            <Badge variant="info">{t("faeValidation.vat", { amount: f.money(current.totalVat) })}</Badge>
            <Badge variant="info">{t("faeValidation.ttc", { amount: f.money(current.totalTtc) })}</Badge>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("faeValidation.none")}</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" disabled={busy} onClick={load}>
            <RefreshCw className={busy && !proposal ? "animate-spin" : undefined} strokeWidth={1.8} />
            {proposal ? t("faeAccruals.reload") : t("faeAccruals.load")}
          </Button>
          {proposal && lines.length > 0 && (
            <>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => (current ? setConfirm(true) : generate())}
              >
                <DatabaseZap strokeWidth={1.8} />
                {current ? t("faeValidation.validateAgain") : t("faeValidation.validate")}
              </Button>
              <Button variant="outline" disabled={busy} onClick={exportExcel}>
                <FileSpreadsheet strokeWidth={1.8} />
                {t("faeAccruals.export")}
              </Button>
            </>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {proposal && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1 text-sm">
                <label htmlFor={invoiceDateId} className="eyebrow block text-muted-foreground">
                  {t("faeAccruals.invoiceDate")}
                </label>
                <Input
                  id={invoiceDateId}
                  type="date"
                  className="w-44"
                  value={invoiceDate}
                  disabled={busy}
                  onChange={(e) => e.target.value && setInvoiceDate(e.target.value)}
                />
              </div>
              {Object.keys(edits).length > 0 && (
                <Button variant="ghost" disabled={busy} onClick={() => setEdits({})}>
                  {t("faeAccruals.resetEdits")}
                </Button>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Badge variant="info">{t("faeValidation.rows", { count: lines.length })}</Badge>
                <Badge variant="info">{t("faeValidation.ht", { amount: f.money(totals.ht) })}</Badge>
                <Badge variant="info">{t("faeValidation.vat", { amount: f.money(totals.vat) })}</Badge>
                <Badge variant="info">{t("faeValidation.ttc", { amount: f.money(totals.ttc) })}</Badge>
                <Badge variant="secondary">{t("fae.requests", { count: proposal.requests })}</Badge>
              </div>
            </div>
            <p className="text-sm text-muted-foreground">
              {proposal.snapshot
                ? t("faeAccruals.delays", {
                    customers: proposal.delays.customers,
                    global: proposal.delays.globalDays ?? "—",
                  })
                : t("faeAccruals.noSnapshot")}
            </p>
            {FLAGS.map(
              (flag) =>
                flagCount(flag) > 0 && (
                  <p key={flag} className="text-sm text-warning">
                    {t(`faeAccruals.flags.${flag}`, {
                      count: flagCount(flag),
                      global: proposal.delays.globalDays ?? "—",
                    })}
                  </p>
                ),
            )}
            {proposal.issues.length > 0 && (
              <details>
                <summary className="cursor-pointer text-warning">
                  {t("fae.issues", { count: proposal.issues.length })}
                </summary>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  {proposal.issues.slice(0, 50).map((issue) => (
                    <li key={issue}>{localizeMessage(t, issue)}</li>
                  ))}
                </ul>
              </details>
            )}
            {lines.length === 0 ? (
              <p className="py-6 text-center text-muted-foreground">
                {t("faeAccruals.noneFound", { month: f.month(month, true) })}
              </p>
            ) : (
              <div className="max-h-[28rem] overflow-auto rounded-md border border-border">
                <Table>
                  <TableHeader className="sticky top-0 bg-card">
                    <TableRow>
                      <TableHead>{t("faeAccruals.col.customer")}</TableHead>
                      <TableHead>{t("faeAccruals.col.label")}</TableHead>
                      <TableHead>{t("faeAccruals.col.code")}</TableHead>
                      <TableHead>{t("faeAccruals.col.period")}</TableHead>
                      <TableHead className="text-right">{t("faeAccruals.col.ht")}</TableHead>
                      <TableHead className="text-right">{t("faeAccruals.col.vat")}</TableHead>
                      <TableHead className="text-right">{t("faeAccruals.col.ttc")}</TableHead>
                      <TableHead>{t("faeAccruals.col.invoiceDate")}</TableHead>
                      <TableHead className="text-right">{t("faeAccruals.col.delay")}</TableHead>
                      <TableHead>{t("faeAccruals.col.expected")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lines.map((line) => (
                      <TableRow key={line.key}>
                        <TableCell className="max-w-40 truncate" title={line.billableCustomer ?? undefined}>
                          {line.endCustomer ?? "—"}
                        </TableCell>
                        <TableCell className="max-w-64 truncate" title={line.label ?? undefined}>
                          {line.label ?? "—"}
                        </TableCell>
                        <TableCell className="figure">{line.longCode ?? "—"}</TableCell>
                        <TableCell className="figure whitespace-nowrap">
                          {line.periodStartDate && line.periodEndDate
                            ? `${f.date(line.periodStartDate)} → ${f.date(line.periodEndDate)}`
                            : "—"}
                        </TableCell>
                        <TableCell className="figure text-right">{f.money(line.baseAmountExVat)}</TableCell>
                        <TableCell className="figure text-right">{f.money(line.amountVat)}</TableCell>
                        <TableCell className="figure text-right">{f.money(line.amountIncVat)}</TableCell>
                        <TableCell>
                          <Input
                            type="date"
                            className="w-40"
                            aria-label={t("faeAccruals.col.invoiceDate")}
                            value={line.invoiceDate}
                            disabled={busy}
                            onChange={(e) =>
                              e.target.value && edit(line.key, { invoiceDate: e.target.value })
                            }
                          />
                        </TableCell>
                        <TableCell className="figure text-right">
                          {line.delayDays === null ? "—" : line.delayDays}
                          {line.flags.includes("delayGlobal") && (
                            <Badge variant="warning" className="ml-1" title={t("faeAccruals.globalHint")}>
                              {t("faeAccruals.global")}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <Input
                            type="date"
                            className="w-40"
                            aria-label={t("faeAccruals.col.expected")}
                            value={line.datePaymentExpected ?? ""}
                            disabled={busy}
                            onChange={(e) => edit(line.key, { datePaymentExpected: e.target.value || null })}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}
      </CardContent>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("faeValidation.confirmTitle", { month: f.month(month, true) })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("faeValidation.confirmBody", { count: current?.rows ?? 0 })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("faeValidation.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={generate}>{t("faeValidation.replace")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
