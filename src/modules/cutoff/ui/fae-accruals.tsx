"use client";
import { DatabaseZap, FileSpreadsheet, Pencil, Plus, RefreshCw, SquarePen, Trash2 } from "lucide-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import { addDays, type IsoDate } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { downloadWorkbook } from "@/lib/excel/workbook";
import type { ActiveFaeValidation, PowerBiAccrual } from "../accruals";
import {
  type FaeAccrualsProposal,
  loadActiveFaeAccrualsAction,
  loadFaeAccrualsAction,
  saveFaeAccrualsAction,
} from "../actions";
import { localizeMessage } from "./localize";

const FLAGS = ["delayGlobal", "delayMissing", "noFactMatch", "vatMissing"] as const;
const AMOUNT = /^-?\d{1,14}(\.\d{1,2})?$/;

type Draft = {
  key: string | null;
  endCustomer: string;
  billableCustomer: string;
  shortCode: string;
  longCode: string;
  project: string;
  revenueCategory: string;
  revenueSubCategory: string;
  label: string;
  account: string;
  periodStartDate: string;
  periodEndDate: string;
  /** Taux en pourcentage (« 20 »). */
  vatPercent: string;
  delayDays: string;
};

const text = (value: string) => value.trim() || null;

/** TVA recalculée à partir du HT et du taux (arrondi demi loin de zéro, comme le reste de l'application). */
function vatFor(base: string, rate: string | null): string | null {
  if (rate === null || !AMOUNT.test(base)) return null;
  return new D(base).times(rate).toDecimalPlaces(2).toFixed(2);
}

const ttcOf = (line: PowerBiAccrual) =>
  AMOUNT.test(line.baseAmountExVat) && AMOUNT.test(line.amountVat)
    ? new D(line.baseAmountExVat).plus(line.amountVat).toFixed(2)
    : null;

const withPaymentDate = (line: PowerBiAccrual, invoiceDate: IsoDate): PowerBiAccrual => ({
  ...line,
  invoiceDate,
  datePaymentExpected: line.delayDays === null ? null : addDays(invoiceDate, line.delayDays),
});

/**
 * Base Power BI de la FAE : part des accruals Pennylane (lignes FAE du grand livre à la clôture) ou de la
 * génération déjà active, permet de modifier toutes les colonnes (montants, dates, client, codes,
 * catégories…), d'ajouter ou de retirer des lignes, puis écrit la table `fae_accrual` lue par Power BI.
 * Indépendant du brouillon et de l'existence de l'écriture FAE dans Pennylane.
 */
export function FaeAccrualsCard({
  month,
  current: initialCurrent,
  primary = false,
  onCurrentChange,
}: {
  month: string;
  current: ActiveFaeValidation | null;
  /** Action principale de la clôture (date de facturation prévisionnelle renseignée). */
  primary?: boolean;
  onCurrentChange?: (current: ActiveFaeValidation | null) => void;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<FaeAccrualsProposal | null>(null);
  const [original, setOriginal] = useState<PowerBiAccrual[] | null>(null);
  const [rows, setRows] = useState<PowerBiAccrual[] | null>(null);
  const [fromActive, setFromActive] = useState(false);
  const [current, setCurrent] = useState(initialCurrent);
  const [invoiceDate, setInvoiceDate] = useState("");
  const [manualPay, setManualPay] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [dialog, setDialog] = useState<Draft | null>(null);
  const invoiceDateId = useId();

  const lines = useMemo(
    () => (rows ?? []).map((line) => ({ ...line, amountIncVat: ttcOf(line) ?? "0.00" })),
    [rows],
  );
  const invalid = useMemo(
    () => lines.some((line) => !AMOUNT.test(line.baseAmountExVat) || !AMOUNT.test(line.amountVat)),
    [lines],
  );
  const totals = useMemo(() => {
    const sum = (pick: (line: PowerBiAccrual) => string) =>
      lines
        .reduce((total, line) => (AMOUNT.test(pick(line)) ? total.plus(pick(line)) : total), new D(0))
        .toFixed(2);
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

  function startEditing(next: PowerBiAccrual[], active: boolean, manual: Set<string>) {
    setOriginal(next);
    setRows(next);
    setFromActive(active);
    setManualPay(manual);
  }

  const load = () =>
    guarded(async () => {
      const next = await loadFaeAccrualsAction(month);
      setProposal(next);
      setInvoiceDate(next.defaultInvoiceDate);
      startEditing(next.accruals, false, new Set());
      if (!next.accruals.length) toast.info(t("faeAccruals.noneFound", { month: f.month(month, true) }));
    });

  const loadActive = () =>
    guarded(async () => {
      const next = await loadActiveFaeAccrualsAction(month);
      setProposal(null);
      setInvoiceDate(next[0]?.invoiceDate ?? "");
      // Les dates de paiement enregistrées sont conservées telles quelles tant qu'on ne les touche pas.
      startEditing(next, true, new Set(next.map((line) => line.key)));
      if (!next.length) toast.info(t("faeAccruals.noActive"));
    });

  const generate = () =>
    guarded(async () => {
      setConfirm(false);
      const result = await saveFaeAccrualsAction(month, lines);
      setCurrent(result.current);
      onCurrentChange?.(result.current);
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

  const update = (key: string, patch: (line: PowerBiAccrual) => PowerBiAccrual) =>
    setRows((previous) => previous?.map((line) => (line.key === key ? patch(line) : line)) ?? null);

  const setLineInvoiceDate = (key: string, date: IsoDate) =>
    update(key, (line) =>
      manualPay.has(key) ? { ...line, invoiceDate: date } : withPaymentDate(line, date),
    );

  const setAllInvoiceDates = (date: IsoDate) => {
    setInvoiceDate(date);
    setRows(
      (previous) =>
        previous?.map((line) =>
          manualPay.has(line.key) ? { ...line, invoiceDate: date } : withPaymentDate(line, date),
        ) ?? null,
    );
  };

  const setPaymentDate = (key: string, date: IsoDate | null) => {
    setManualPay((previous) => new Set(previous).add(key));
    update(key, (line) => ({ ...line, datePaymentExpected: date }));
  };

  const setBase = (key: string, value: string) =>
    update(key, (line) => {
      const vat = vatFor(value, line.vatRate);
      return { ...line, baseAmountExVat: value, amountVat: vat ?? line.amountVat };
    });

  const openDialog = (line: PowerBiAccrual | null) =>
    setDialog({
      key: line?.key ?? null,
      endCustomer: line?.endCustomer ?? "",
      billableCustomer: line?.billableCustomer ?? "",
      shortCode: line?.shortCode ?? "",
      longCode: line?.longCode ?? "",
      project: line?.project ?? "",
      revenueCategory: line?.revenueCategory ?? "",
      revenueSubCategory: line?.revenueSubCategory ?? "",
      label: line?.label ?? "",
      account: line?.account ?? "",
      periodStartDate: line?.periodStartDate ?? "",
      periodEndDate: line?.periodEndDate ?? "",
      vatPercent: line?.vatRate == null ? "" : new D(line.vatRate).times(100).toFixed(),
      delayDays: line?.delayDays == null ? "" : String(line.delayDays),
    });

  function saveDialog() {
    if (!dialog) return;
    const percent = dialog.vatPercent.trim().replace(",", ".");
    const vatRate = percent === "" ? null : new D(percent).div(100).toFixed();
    const delay = dialog.delayDays.trim() === "" ? null : Number(dialog.delayDays);
    const fields = {
      endCustomer: text(dialog.endCustomer),
      billableCustomer: text(dialog.billableCustomer),
      shortCode: text(dialog.shortCode),
      longCode: text(dialog.longCode),
      project: text(dialog.project),
      revenueCategory: text(dialog.revenueCategory),
      revenueSubCategory: text(dialog.revenueSubCategory),
      label: text(dialog.label),
      account: text(dialog.account),
      periodStartDate: (dialog.periodStartDate || null) as IsoDate | null,
      periodEndDate: (dialog.periodEndDate || null) as IsoDate | null,
      vatRate,
      delayDays: delay,
    };
    if (dialog.key === null) {
      const key = `manuel-${Date.now().toString(36)}`;
      const base: PowerBiAccrual = {
        key,
        ...fields,
        baseAmountExVat: "0.00",
        amountVat: "0.00",
        amountIncVat: "0.00",
        invoiceDate: (invoiceDate || proposal?.defaultInvoiceDate || `${month}-28`) as IsoDate,
        datePaymentExpected: null,
        flags: [],
      };
      setRows((previous) => [...(previous ?? []), withPaymentDate(base, base.invoiceDate)]);
    } else {
      const key = dialog.key;
      update(key, (line) => {
        const next = { ...line, ...fields };
        // Taux ou délai modifiés : TVA et date de paiement suivent, sauf saisie manuelle de la date.
        const vat = vatFor(next.baseAmountExVat, vatRate);
        const moved = manualPay.has(key) ? next : withPaymentDate(next, next.invoiceDate);
        return { ...moved, amountVat: vat ?? moved.amountVat };
      });
    }
    setDialog(null);
  }

  const remove = (key: string) => setRows((previous) => previous?.filter((line) => line.key !== key) ?? null);
  const dirty = rows !== null && original !== null && JSON.stringify(rows) !== JSON.stringify(original);
  const dialogField = (key: keyof Draft, label: string, type: "text" | "date" | "number" = "text") => (
    <div className="space-y-1">
      <label htmlFor={`fae-${key}`} className="text-xs font-medium text-ink-2">
        {label}
      </label>
      <Input
        id={`fae-${key}`}
        type={type}
        value={dialog?.[key] ?? ""}
        onChange={(e) => dialog && setDialog({ ...dialog, [key]: e.target.value })}
      />
    </div>
  );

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
            <RefreshCw className={busy && !rows ? "animate-spin" : undefined} strokeWidth={1.8} />
            {rows && !fromActive ? t("faeAccruals.reload") : t("faeAccruals.load")}
          </Button>
          {current && (
            <Button variant="secondary" disabled={busy} onClick={loadActive}>
              <SquarePen strokeWidth={1.8} />
              {t("faeAccruals.loadActive")}
            </Button>
          )}
          {rows && lines.length > 0 && (
            <>
              <Button
                variant={primary ? "default" : "secondary"}
                disabled={busy || invalid}
                onClick={() => (current ? setConfirm(true) : generate())}
              >
                <DatabaseZap strokeWidth={1.8} />
                {current ? t("faeValidation.validateAgain") : t("faeValidation.validate")}
              </Button>
              <Button variant="outline" disabled={busy || invalid} onClick={exportExcel}>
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
        {rows && (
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
                  onChange={(e) => e.target.value && setAllInvoiceDates(e.target.value)}
                />
              </div>
              <Button variant="outline" disabled={busy} onClick={() => openDialog(null)}>
                <Plus strokeWidth={1.8} /> {t("faeAccruals.addLine")}
              </Button>
              {dirty && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setRows(original);
                    setManualPay(fromActive ? new Set((original ?? []).map((l) => l.key)) : new Set());
                  }}
                >
                  {t("faeAccruals.resetEdits")}
                </Button>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Badge variant="info">{t("faeValidation.rows", { count: lines.length })}</Badge>
                <Badge variant="info">{t("faeValidation.ht", { amount: f.money(totals.ht) })}</Badge>
                <Badge variant="info">{t("faeValidation.vat", { amount: f.money(totals.vat) })}</Badge>
                <Badge variant="info">{t("faeValidation.ttc", { amount: f.money(totals.ttc) })}</Badge>
                {proposal && (
                  <Badge variant="secondary">{t("fae.requests", { count: proposal.requests })}</Badge>
                )}
              </div>
            </div>
            {fromActive && (
              <p className="text-sm text-muted-foreground">
                {t("faeAccruals.activeLoaded", { month: f.month(month, true) })}
              </p>
            )}
            {invalid && <p className="text-sm text-destructive">{t("faeAccruals.invalidAmounts")}</p>}
            {proposal && (
              <p className="text-sm text-muted-foreground">
                {proposal.snapshot
                  ? t("faeAccruals.delays", {
                      customers: proposal.delays.customers,
                      global: proposal.delays.globalDays ?? "—",
                    })
                  : t("faeAccruals.noSnapshot")}
              </p>
            )}
            {proposal &&
              FLAGS.map(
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
            {proposal && proposal.issues.length > 0 && (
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
              <div className="overflow-hidden rounded-lg border border-border">
                <Table maxHeight="32rem" className="table-fixed">
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        {t("faeAccruals.col.customer")} · {t("faeAccruals.col.label")}
                      </TableHead>
                      <TableHead className="hidden w-[15%] xl:table-cell">
                        {t("faeAccruals.col.code")} · {t("faeAccruals.col.period")}
                      </TableHead>
                      <TableHead className="w-[11%] text-right">{t("faeAccruals.col.ht")}</TableHead>
                      <TableHead className="w-[10%] text-right">{t("faeAccruals.col.vat")}</TableHead>
                      <TableHead className="w-[10%] text-right">{t("faeAccruals.col.ttc")}</TableHead>
                      <TableHead className="w-[13%]">{t("faeAccruals.col.invoiceDate")}</TableHead>
                      <TableHead className="w-[7%] text-right">{t("faeAccruals.col.delay")}</TableHead>
                      <TableHead className="w-[13%]">{t("faeAccruals.col.expected")}</TableHead>
                      <TableHead className="w-[76px]">
                        <span className="sr-only">{t("faeAccruals.col.actions")}</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {lines.map((line) => (
                      <TableRow key={line.key}>
                        <TableCell className="min-w-0">
                          <div
                            className="truncate font-medium text-ink"
                            title={line.billableCustomer ?? undefined}
                          >
                            {line.endCustomer ?? "—"}
                          </div>
                          <div
                            className="truncate text-xs text-muted-foreground"
                            title={line.label ?? undefined}
                          >
                            {line.label ?? "—"}
                          </div>
                        </TableCell>
                        <TableCell className="hidden text-xs xl:table-cell">
                          <div className="figure truncate" title={line.longCode ?? undefined}>
                            {line.longCode ?? "—"}
                          </div>
                          <div className="figure truncate text-muted-foreground">
                            {line.periodStartDate && line.periodEndDate
                              ? `${f.date(line.periodStartDate)} → ${f.date(line.periodEndDate)}`
                              : "—"}
                          </div>
                        </TableCell>
                        {(["baseAmountExVat", "amountVat"] as const).map((field) => (
                          <TableCell key={field} className="p-1">
                            <Input
                              inputMode="decimal"
                              className="figure h-8 w-full px-2 text-right"
                              aria-label={t(`faeAccruals.col.${field === "baseAmountExVat" ? "ht" : "vat"}`)}
                              aria-invalid={!AMOUNT.test(line[field])}
                              value={line[field]}
                              disabled={busy}
                              onChange={(e) => {
                                const value = e.target.value.replace(",", ".");
                                if (field === "baseAmountExVat") setBase(line.key, value);
                                else update(line.key, (l) => ({ ...l, amountVat: value }));
                              }}
                            />
                          </TableCell>
                        ))}
                        <TableCell className="figure text-right">{f.money(line.amountIncVat)}</TableCell>
                        <TableCell>
                          <Input
                            type="date"
                            className="h-8 w-full px-1.5 text-xs"
                            aria-label={t("faeAccruals.col.invoiceDate")}
                            value={line.invoiceDate}
                            disabled={busy}
                            onChange={(e) => e.target.value && setLineInvoiceDate(line.key, e.target.value)}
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
                            className="h-8 w-full px-1.5 text-xs"
                            aria-label={t("faeAccruals.col.expected")}
                            value={line.datePaymentExpected ?? ""}
                            disabled={busy}
                            onChange={(e) => setPaymentDate(line.key, e.target.value || null)}
                          />
                        </TableCell>
                        <TableCell className="px-1 text-right">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("faeAccruals.edit")}
                            title={t("faeAccruals.edit")}
                            disabled={busy}
                            onClick={() => openDialog(line)}
                          >
                            <Pencil aria-hidden />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            className="text-destructive hover:text-destructive"
                            aria-label={t("faeAccruals.remove")}
                            title={t("faeAccruals.remove")}
                            disabled={busy}
                            onClick={() => remove(line.key)}
                          >
                            <Trash2 aria-hidden />
                          </Button>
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

      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {dialog?.key === null ? t("faeAccruals.dialog.addTitle") : t("faeAccruals.dialog.editTitle")}
            </DialogTitle>
            <DialogDescription>{t("faeAccruals.dialog.description")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            {dialogField("endCustomer", t("faeAccruals.dialog.endCustomer"))}
            {dialogField("billableCustomer", t("faeAccruals.dialog.billableCustomer"))}
            {dialogField("longCode", t("faeAccruals.dialog.longCode"))}
            {dialogField("shortCode", t("faeAccruals.dialog.shortCode"))}
            {dialogField("project", t("faeAccruals.dialog.project"))}
            {dialogField("account", t("faeAccruals.dialog.account"))}
            {dialogField("revenueCategory", t("faeAccruals.dialog.revenueCategory"))}
            {dialogField("revenueSubCategory", t("faeAccruals.dialog.revenueSubCategory"))}
            <div className="sm:col-span-2">{dialogField("label", t("faeAccruals.dialog.label"))}</div>
            {dialogField("periodStartDate", t("faeAccruals.dialog.periodStart"), "date")}
            {dialogField("periodEndDate", t("faeAccruals.dialog.periodEnd"), "date")}
            {dialogField("vatPercent", t("faeAccruals.dialog.vatPercent"))}
            {dialogField("delayDays", t("faeAccruals.dialog.delay"), "number")}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              {t("faeAccruals.dialog.cancel")}
            </Button>
            <Button disabled={!dialog?.endCustomer.trim()} onClick={saveDialog}>
              {t("faeAccruals.dialog.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
