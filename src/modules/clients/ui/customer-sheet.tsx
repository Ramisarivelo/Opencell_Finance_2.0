"use client";

import { Pencil, Plus, Trash2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import {
  addAliasAction,
  createCustomerAction,
  customerDetail,
  deleteCustomerAction,
  deleteLineAction,
  removeAliasAction,
  updateCustomerAction,
} from "../actions";
import {
  type BillingLine,
  type ClientsState,
  CUSTOMER_STATUSES,
  type Customer,
  type CustomerStatus,
  type CustomerSummary,
  type InvoiceVatHint,
  VAT_REGIMES,
  type VatRegime,
} from "../core/types";
import { sameVatRate } from "../core/vat";
import { LineDialog } from "./line-dialog";
import { FIELD, intOrNull, orNull, vatInput, vatLabel } from "./shared";

type Form = {
  name: string;
  status: CustomerStatus;
  billableId: string;
  country: string;
  shortCode: string;
  groupName: string;
  currency: string;
  vat: string;
  regime: VatRegime | "";
  delay: string;
  pennylane: string;
  notes: string;
};

const EMPTY: Form = {
  name: "",
  status: "active",
  billableId: "",
  country: "",
  shortCode: "",
  groupName: "",
  currency: "EUR",
  vat: "",
  regime: "",
  delay: "",
  pennylane: "",
  notes: "",
};

function toForm(c: Customer): Form {
  return {
    name: c.name,
    status: c.status,
    billableId: c.billableCustomerId ?? "",
    country: c.country ?? "",
    shortCode: c.shortCode ?? "",
    groupName: c.groupName ?? "",
    currency: c.currency,
    vat: vatInput(c.vatRate),
    regime: c.vatRegime ?? "",
    delay: c.paymentDelayDays?.toString() ?? "",
    pennylane: c.pennylaneCustomerId ?? "",
    notes: c.notes ?? "",
  };
}

/** Fiche d'un client : identité, TVA, délai, alias et lignes de facturation de référence. */
export function CustomerSheet({
  target,
  canEdit,
  customers,
  hint,
  onClose,
  onSelect,
  onState,
  onRefresh,
}: {
  /** Identifiant de la fiche, `"new"` pour une création, `null` = fermé. */
  target: string | null;
  canEdit: boolean;
  customers: CustomerSummary[];
  hint: InvoiceVatHint | null;
  onClose: () => void;
  onSelect: (id: string) => void;
  onState: (state: ClientsState) => void;
  onRefresh: () => Promise<void>;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const [detail, setDetail] = useState<Customer | null>(null);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [alias, setAlias] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [lineDialog, setLineDialog] = useState<{ line: BillingLine | null } | null>(null);
  const isNew = target === "new";

  const load = useCallback(async (id: string) => {
    setLoading(true);
    const data = await customerDetail(id);
    setDetail(data);
    if (data) setForm(toForm(data));
    setLoading(false);
  }, []);

  useEffect(() => {
    setDetail(null);
    setAlias("");
    if (target === null) return;
    if (target === "new") {
      setForm(EMPTY);
      return;
    }
    void load(target);
  }, [target, load]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const disabled = !canEdit || busy;

  function input() {
    return {
      name: form.name,
      status: form.status,
      billableCustomerId: form.billableId === "" ? null : form.billableId,
      country: orNull(form.country),
      shortCode: orNull(form.shortCode),
      groupName: orNull(form.groupName),
      currency: form.currency.trim().toUpperCase() || "EUR",
      vatRate: orNull(form.vat),
      vatRegime: form.regime === "" ? null : form.regime,
      paymentDelayDays: intOrNull(form.delay),
      pennylaneCustomerId: orNull(form.pennylane),
      notes: orNull(form.notes),
    };
  }

  async function save() {
    setBusy(true);
    try {
      if (isNew) {
        const result = await createCustomerAction(input());
        if (!result.ok) return void toast.error(result.error);
        toast.success(t("sheet.created", { name: form.name.trim() }));
        onState(result.data.state);
        onSelect(result.data.id);
        return;
      }
      if (!detail) return;
      const result = await updateCustomerAction(detail.id, input(), detail.updatedAt);
      if (!result.ok) return void toast.error(result.error);
      toast.success(t("sheet.saved"));
      onState(result.data.state);
      await load(detail.id);
    } finally {
      setBusy(false);
    }
  }

  async function addAlias() {
    if (!detail || alias.trim() === "") return;
    setBusy(true);
    const result = await addAliasAction(detail.id, alias);
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    setAlias("");
    onState(result.data);
    await load(detail.id);
  }

  async function removeAlias(id: string) {
    if (!detail) return;
    setBusy(true);
    const result = await removeAliasAction(id);
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    onState(result.data);
    await load(detail.id);
  }

  async function removeLine(id: string) {
    if (!detail) return;
    setBusy(true);
    const result = await deleteLineAction(id);
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    toast.success(t("sheet.lines.removed"));
    await Promise.all([load(detail.id), onRefresh()]);
  }

  async function remove() {
    if (!detail) return;
    setBusy(true);
    const result = await deleteCustomerAction(detail.id);
    setBusy(false);
    setConfirmDelete(false);
    if (!result.ok) return void toast.error(result.error);
    toast.success(t("sheet.deleted"));
    onState(result.data);
    onClose();
  }

  const others = customers.filter((c) => c.id !== detail?.id);
  const vatDiffers =
    hint !== null && form.vat.trim() !== "" && !sameVatRate(hint.rate, form.vat.replace("%", "").trim());

  return (
    <>
      <Sheet open={target !== null} onOpenChange={(open) => !open && onClose()}>
        <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-3xl" showCloseButton>
          <SheetHeader className="gap-1 border-b pr-12">
            <SheetTitle className="font-heading text-lg font-semibold text-ink">
              {isNew ? t("sheet.titleNew") : (detail?.name ?? "…")}
            </SheetTitle>
            <SheetDescription className="text-xs">{t("sheet.description")}</SheetDescription>
          </SheetHeader>

          <div className="space-y-6 p-4">
            {!canEdit && (
              <p className="rounded-md border border-border/60 bg-muted/40 p-2 text-xs text-muted-foreground">
                {t("sheet.readOnly")}
              </p>
            )}
            {loading && !isNew && <p className="text-sm text-muted-foreground">{t("sheet.loading")}</p>}

            {(isNew || detail) && (
              <form
                className="grid gap-3 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
                  {t("sheet.fields.name")}
                  <Input
                    required
                    disabled={disabled}
                    value={form.name}
                    onChange={(e) => set("name", e.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.status")}
                  <select
                    className={FIELD}
                    disabled={disabled}
                    value={form.status}
                    onChange={(e) => set("status", e.target.value as CustomerStatus)}
                  >
                    {CUSTOMER_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {t(`status.${s}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.billable")}
                  <select
                    className={FIELD}
                    disabled={disabled}
                    value={form.billableId}
                    onChange={(e) => set("billableId", e.target.value)}
                  >
                    <option value="">{t("sheet.fields.billableNone")}</option>
                    {others.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.vat")}
                  <Input
                    inputMode="decimal"
                    disabled={disabled}
                    value={form.vat}
                    onChange={(e) => set("vat", e.target.value)}
                  />
                  <span className="block font-normal text-muted-foreground">{t("sheet.fields.vatHelp")}</span>
                  {hint && (
                    <span className="flex flex-wrap items-center gap-1.5 pt-0.5 font-normal">
                      <span className="text-muted-foreground">
                        {t("sheet.vatHint", {
                          date: hint.invoiceDate ? f.date(hint.invoiceDate) : "—",
                          rate: vatLabel(hint.rate, f).replace(/ %$/, ""),
                        })}
                      </span>
                      {form.vat.trim() !== "" && (
                        <Badge variant={vatDiffers ? "warning" : "success"}>
                          {t(vatDiffers ? "sheet.vatDiffers" : "sheet.vatMatches")}
                        </Badge>
                      )}
                    </span>
                  )}
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.vatRegime")}
                  <select
                    className={FIELD}
                    disabled={disabled}
                    value={form.regime}
                    onChange={(e) => set("regime", e.target.value as VatRegime | "")}
                  >
                    <option value="">{t("sheet.fields.regimeNone")}</option>
                    {VAT_REGIMES.map((r) => (
                      <option key={r} value={r}>
                        {t(`regimes.${r}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.delay")}
                  <Input
                    inputMode="numeric"
                    disabled={disabled}
                    value={form.delay}
                    onChange={(e) => set("delay", e.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.currency")}
                  <Input
                    maxLength={3}
                    disabled={disabled}
                    value={form.currency}
                    onChange={(e) => set("currency", e.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.country")}
                  <Input
                    disabled={disabled}
                    value={form.country}
                    onChange={(e) => set("country", e.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.shortCode")}
                  <Input
                    disabled={disabled}
                    value={form.shortCode}
                    onChange={(e) => set("shortCode", e.target.value)}
                  />
                  <span className="block font-normal text-muted-foreground">
                    {t("sheet.fields.shortCodeHelp")}
                  </span>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.groupName")}
                  <Input
                    disabled={disabled}
                    value={form.groupName}
                    onChange={(e) => set("groupName", e.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.pennylane")}
                  <Input
                    disabled={disabled}
                    value={form.pennylane}
                    onChange={(e) => set("pennylane", e.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.fields.notes")}
                  <Input
                    disabled={disabled}
                    value={form.notes}
                    onChange={(e) => set("notes", e.target.value)}
                  />
                </label>
                {canEdit && (
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                    {!isNew ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        disabled={busy}
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 aria-hidden /> {t("sheet.delete")}
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button type="submit" disabled={busy || form.name.trim() === ""}>
                      {busy ? t("sheet.saving") : isNew ? t("sheet.create") : t("sheet.save")}
                    </Button>
                  </div>
                )}
              </form>
            )}

            {detail && (
              <>
                <section className="space-y-2">
                  <h3 className="font-heading text-sm font-semibold text-ink">{t("sheet.aliases.title")}</h3>
                  <p className="text-xs text-muted-foreground">{t("sheet.aliases.help")}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.aliases.length === 0 && (
                      <span className="text-xs text-muted-foreground">{t("sheet.aliases.empty")}</span>
                    )}
                    {detail.aliases.map((a) => (
                      <Badge
                        key={a.id}
                        variant="secondary"
                        title={t("sheet.aliases.sourceLabel", { source: a.source })}
                      >
                        {a.alias}
                        {canEdit && (
                          <button
                            type="button"
                            className="ml-1 rounded-sm hover:text-destructive"
                            aria-label={t("sheet.aliases.remove", { alias: a.alias })}
                            disabled={busy}
                            onClick={() => void removeAlias(a.id)}
                          >
                            <X aria-hidden />
                          </button>
                        )}
                      </Badge>
                    ))}
                  </div>
                  {canEdit && (
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void addAlias();
                      }}
                    >
                      <Input
                        value={alias}
                        placeholder={t("sheet.aliases.placeholder")}
                        onChange={(e) => setAlias(e.target.value)}
                      />
                      <Button type="submit" variant="outline" disabled={busy || alias.trim() === ""}>
                        {t("sheet.aliases.add")}
                      </Button>
                    </form>
                  )}
                </section>

                <section className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-heading text-sm font-semibold text-ink">{t("sheet.lines.title")}</h3>
                    {canEdit && (
                      <Button variant="outline" size="sm" onClick={() => setLineDialog({ line: null })}>
                        <Plus aria-hidden /> {t("sheet.lines.add")}
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">{t("sheet.lines.help")}</p>
                  {detail.lines.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("sheet.lines.empty")}</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table className="min-w-[640px]">
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("sheet.lines.columns.kind")}</TableHead>
                            <TableHead>{t("sheet.lines.columns.project")}</TableHead>
                            <TableHead>{t("sheet.lines.columns.product")}</TableHead>
                            <TableHead>{t("sheet.lines.columns.frequency")}</TableHead>
                            <TableHead className="text-right">{t("sheet.lines.columns.vat")}</TableHead>
                            <TableHead className="text-right">
                              {t("sheet.lines.columns.firstBilling")}
                            </TableHead>
                            <TableHead>{t("sheet.lines.columns.status")}</TableHead>
                            <TableHead className="w-24" />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {detail.lines.map((line) => (
                            <TableRow
                              key={line.id}
                              className={line.status === "ended" ? "opacity-60" : undefined}
                            >
                              <TableCell>
                                <Badge variant={line.kind === "mrr" ? "info" : "brand"}>
                                  {t(`kinds.${line.kind}`)}
                                </Badge>
                              </TableCell>
                              <TableCell className="font-medium text-ink">
                                {line.projectCode || "—"}
                                {line.projectName && (
                                  <div className="text-xs font-normal text-muted-foreground">
                                    {line.projectName}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell>{line.product || "—"}</TableCell>
                              <TableCell>
                                {line.frequency ? t(`frequencies.${line.frequency}`) : "—"}
                              </TableCell>
                              <TableCell className="figure text-right">
                                {line.vatRate ? vatLabel(line.vatRate, f) : "—"}
                              </TableCell>
                              <TableCell className="figure text-right">
                                {line.firstBillingDate ? f.date(line.firstBillingDate) : "—"}
                              </TableCell>
                              <TableCell>
                                <Badge variant={line.status === "active" ? "success" : "secondary"}>
                                  {t(`lineStatus.${line.status}`)}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-right">
                                {canEdit && (
                                  <div className="flex justify-end gap-1">
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      aria-label={t("sheet.lines.edit")}
                                      onClick={() => setLineDialog({ line })}
                                    >
                                      <Pencil aria-hidden />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      className="text-destructive hover:text-destructive"
                                      aria-label={t("sheet.lines.remove")}
                                      disabled={busy}
                                      onClick={() => void removeLine(line.id)}
                                    >
                                      <Trash2 aria-hidden />
                                    </Button>
                                  </div>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {detail && (
        <LineDialog
          open={lineDialog !== null}
          onOpenChange={(open) => !open && setLineDialog(null)}
          customerId={detail.id}
          line={lineDialog?.line ?? null}
          onSaved={() => {
            void Promise.all([load(detail.id), onRefresh()]);
          }}
        />
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sheet.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sheet.deleteBody", { name: detail?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("sheet.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>{t("sheet.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
