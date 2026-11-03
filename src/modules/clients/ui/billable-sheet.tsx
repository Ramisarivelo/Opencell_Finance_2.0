"use client";

import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/use-format";
import type { Format } from "@/lib/core/format";
import {
  billableDetail,
  createBillableAction,
  deleteBillableAction,
  invoiceVatHints,
  updateBillableAction,
} from "../actions";
import {
  BILLABLE_STATUSES,
  type BillableDetail,
  type BillableInput,
  type BillableStatus,
  type ClientsState,
  type InvoiceVatHint,
  VAT_REGIMES,
  type VatRegime,
} from "../core/types";
import { parseVatRate, sameVatRate } from "../core/vat";
import { AliasEditor } from "./alias-editor";
import { LinesGrid } from "./lines-grid";
import { MergeSection } from "./merge-section";
import {
  FIELD,
  formatTimestamp,
  orNull,
  parseDays,
  useActionRunner,
  useLatest,
  vatInput,
  vatLabel,
} from "./shared";

type Form = {
  name: string;
  legalName: string;
  status: BillableStatus;
  pennylane: string;
  country: string;
  city: string;
  currency: string;
  vat: string;
  regime: VatRegime | "";
  delay: string;
  notes: string;
};

const EMPTY: Form = {
  name: "",
  legalName: "",
  status: "active",
  pennylane: "",
  country: "",
  city: "",
  currency: "EUR",
  vat: "",
  regime: "",
  delay: "",
  notes: "",
};

const toForm = (billable: BillableDetail, lang: Format["lang"]): Form => ({
  name: billable.name,
  legalName: billable.legalName ?? "",
  status: billable.status,
  pennylane: billable.pennylaneCustomerId ?? "",
  country: billable.country ?? "",
  city: billable.city ?? "",
  currency: billable.currency,
  vat: vatInput(billable.vatRate, lang),
  regime: billable.vatRegime ?? "",
  delay: billable.paymentDelayDays?.toString() ?? "",
  notes: billable.notes ?? "",
});

/**
 * Fiche d'un client facturé : identité, TVA et délai déclaré (que les lignes héritent), dernière TVA
 * facturée, alias, clients finaux facturés, lignes en place, fusion et suppression.
 */
export function BillableSheet({
  target,
  canEdit,
  state,
  onClose,
  onState,
  onSelect,
  onOpenEnd,
  onChanged,
}: {
  /** Identifiant de la fiche, `"new"` pour une création, `null` = fermée. */
  target: string | null;
  canEdit: boolean;
  state: ClientsState;
  onClose: () => void;
  onState: (state: ClientsState) => void;
  /** Ouvre une fiche (celle qui vient d'être créée). */
  onSelect: (id: string) => void;
  /** Ouvre la fiche d'un client final facturé. */
  onOpenEnd: (id: string) => void;
  onChanged: () => void;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const run = useActionRunner();
  const tRef = useLatest(t);
  const onCloseRef = useLatest(onClose);
  const [detail, setDetail] = useState<BillableDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [hints, setHints] = useState<Record<string, InvoiceVatHint>>({});
  const isNew = target === "new";
  const loadToken = useRef(0);
  const langRef = useLatest(f.lang);

  const load = useCallback(
    async (id: string, resetForm: boolean) => {
      const token = ++loadToken.current;
      setLoading(true);
      try {
        const data = await billableDetail(id);
        if (token !== loadToken.current) return;
        if (data === null) {
          toast.error(tRef.current("errors.NOT_FOUND"));
          onCloseRef.current();
          return;
        }
        setDetail(data);
        if (resetForm) setForm(toForm(data, langRef.current));
      } catch (error) {
        if (token !== loadToken.current) return;
        toast.error(
          tRef.current("errors.UNEXPECTED", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      } finally {
        if (token === loadToken.current) setLoading(false);
      }
    },
    [tRef, onCloseRef, langRef],
  );

  useEffect(() => {
    if (target === null) return;
    setDetail(null);
    setConfirmDelete(false);
    if (target === "new") {
      loadToken.current++;
      setLoading(false);
      setForm(EMPTY);
      return;
    }
    void load(target, true);
  }, [target, load]);

  // Dernières TVA facturées : lecture lourde de Fact_Revenue, faite une seule fois (par instantané), à la
  // première ouverture d'une fiche existante.
  const hintsRequested = useRef<string | null>(null);
  const snapshotKey = state.snapshot?.fetchedAt ?? "none";
  useEffect(() => {
    if (target === null || target === "new" || hintsRequested.current === snapshotKey) return;
    hintsRequested.current = snapshotKey;
    invoiceVatHints()
      .then((result) => setHints(result.hints))
      .catch(() => setHints({}));
  }, [target, snapshotKey]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const disabled = !canEdit || busy;
  const dirty = isNew || (detail !== null && JSON.stringify(form) !== JSON.stringify(toForm(detail, f.lang)));

  const otherBillables = useMemo(
    () =>
      state.billables
        .filter((billable) => billable.id !== detail?.id)
        .map((billable) => ({ id: billable.id, name: billable.name })),
    [state.billables, detail?.id],
  );

  const hint = detail ? (hints[detail.id] ?? null) : null;
  const typedVat = parseVatRate(form.vat);
  const vatDiffers = hint !== null && typedVat !== null && !sameVatRate(hint.rate, typedVat);

  function buildInput(): BillableInput | null {
    const delay = parseDays(form.delay);
    if (delay === undefined) {
      toast.error(t("errors.DELAY_INVALID"));
      return null;
    }
    const currency = form.currency.trim().toUpperCase() || "EUR";
    if (currency.length !== 3) {
      toast.error(t("errors.CURRENCY_INVALID"));
      return null;
    }
    return {
      name: form.name.trim(),
      legalName: orNull(form.legalName),
      status: form.status,
      pennylaneCustomerId: orNull(form.pennylane),
      country: orNull(form.country),
      city: orNull(form.city),
      currency,
      vatRate: orNull(form.vat),
      vatRegime: form.regime === "" ? null : form.regime,
      paymentDelayDays: delay,
      notes: orNull(form.notes),
    };
  }

  async function save() {
    if (form.name.trim() === "") return;
    const input = buildInput();
    if (!input) return;
    setBusy(true);
    try {
      if (isNew) {
        const result = await run(() => createBillableAction(input));
        if (!result.ok) return;
        toast.success(t("sheet.billable.created", { name: input.name }));
        onState(result.data.state);
        onSelect(result.data.id);
        return;
      }
      if (!detail) return;
      const result = await run(() => updateBillableAction(detail.id, input, detail.updatedAt));
      if (!result.ok) return;
      toast.success(t("sheet.saved"));
      onState(result.data.state);
      await load(detail.id, true);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!detail) return;
    setConfirmDelete(false);
    setBusy(true);
    const result = await run(() => deleteBillableAction(detail.id));
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("sheet.billable.deleted"));
    onState(result.data);
    onClose();
  }

  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-5xl"
        showCloseButton
      >
        <SheetHeader className="gap-1 border-b pr-12">
          <SheetTitle className="font-heading text-lg font-semibold text-ink">
            {isNew ? t("sheet.billable.titleNew") : (detail?.name ?? "…")}
          </SheetTitle>
          <SheetDescription className="text-xs">
            {detail && !isNew
              ? t("sheet.updated", { date: formatTimestamp(detail.updatedAt), user: detail.updatedBy })
              : t("sheet.billable.description")}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 p-4">
          {!canEdit && (
            <p className="rounded-md border border-border/60 bg-muted/40 p-2 text-xs text-muted-foreground">
              {t("sheet.readOnly")}
            </p>
          )}
          {loading && !isNew && <p className="text-sm text-muted-foreground">{t("common.loading")}</p>}

          {(isNew || detail) && (
            <>
              <form
                className="grid gap-3 sm:grid-cols-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
                  {t("sheet.billable.fields.name")}
                  <Input
                    required
                    disabled={disabled}
                    value={form.name}
                    onChange={(event) => set("name", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.legalName")}
                  <Input
                    disabled={disabled}
                    value={form.legalName}
                    onChange={(event) => set("legalName", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.status")}
                  <select
                    className={FIELD}
                    disabled={disabled}
                    value={form.status}
                    onChange={(event) => set("status", event.target.value as BillableStatus)}
                  >
                    {BILLABLE_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {t(`status.${status}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.pennylane")}
                  <Input
                    disabled={disabled}
                    className="figure"
                    value={form.pennylane}
                    onChange={(event) => set("pennylane", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.currency")}
                  <Input
                    disabled={disabled}
                    maxLength={3}
                    className="figure uppercase"
                    value={form.currency}
                    onChange={(event) => set("currency", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.country")}
                  <Input
                    disabled={disabled}
                    value={form.country}
                    onChange={(event) => set("country", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.city")}
                  <Input
                    disabled={disabled}
                    value={form.city}
                    onChange={(event) => set("city", event.target.value)}
                  />
                </label>

                <div className="space-y-1">
                  <label className="block space-y-1 text-xs font-medium text-ink-2">
                    {t("sheet.billable.fields.vat")}
                    <Input
                      inputMode="decimal"
                      disabled={disabled}
                      className="figure"
                      value={form.vat}
                      onChange={(event) => set("vat", event.target.value)}
                    />
                    <span className="block font-normal text-muted-foreground">
                      {t("sheet.billable.fields.vatHelp")}
                    </span>
                  </label>
                  {hint && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-muted-foreground">
                        {t("sheet.billable.vatHint", {
                          date: hint.invoiceDate ? f.date(hint.invoiceDate) : "—",
                          rate: vatLabel(hint.rate, f),
                        })}
                      </span>
                      {typedVat !== null && (
                        <Badge variant={vatDiffers ? "warning" : "success"}>
                          {t(vatDiffers ? "sheet.billable.vatDiffers" : "sheet.billable.vatMatches")}
                        </Badge>
                      )}
                      {canEdit && (typedVat === null || vatDiffers) && (
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-xs"
                          disabled={busy}
                          onClick={() => set("vat", vatInput(hint.rate, f.lang))}
                        >
                          {t("sheet.billable.vatUse")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.billable.fields.vatRegime")}
                  <select
                    className={FIELD}
                    disabled={disabled}
                    value={form.regime}
                    onChange={(event) => set("regime", event.target.value as VatRegime | "")}
                  >
                    <option value="">{t("sheet.billable.fields.regimeNone")}</option>
                    {VAT_REGIMES.map((regime) => (
                      <option key={regime} value={regime}>
                        {t(`regimes.${regime}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
                  {t("sheet.billable.fields.delay")}
                  <Input
                    inputMode="numeric"
                    disabled={disabled}
                    className="figure sm:max-w-48"
                    value={form.delay}
                    onChange={(event) => set("delay", event.target.value)}
                  />
                  <span className="block font-normal text-muted-foreground">
                    {t("sheet.billable.fields.delayHelp")}
                  </span>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
                  {t("sheet.billable.fields.notes")}
                  <Textarea
                    rows={2}
                    disabled={disabled}
                    value={form.notes}
                    onChange={(event) => set("notes", event.target.value)}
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
                        <Trash2 aria-hidden /> {t("common.delete")}
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button type="submit" disabled={busy || !dirty || form.name.trim() === ""}>
                      {busy ? t("common.saving") : isNew ? t("sheet.billable.create") : t("common.save")}
                    </Button>
                  </div>
                )}
              </form>

              {detail && !isNew && (
                <>
                  <AliasEditor
                    party="billable"
                    ownerId={detail.id}
                    aliases={detail.aliases}
                    canEdit={canEdit}
                    onChanged={async (next) => {
                      onState(next);
                      await load(detail.id, false);
                    }}
                  />

                  <section className="space-y-2">
                    <h3 className="font-heading text-sm font-semibold text-ink">
                      {t("sheet.billable.endsTitle")}
                    </h3>
                    <p className="text-xs text-muted-foreground">{t("sheet.billable.endsHelp")}</p>
                    {detail.endCustomers.length === 0 ? (
                      <span className="text-xs text-muted-foreground">{t("sheet.billable.endsEmpty")}</span>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {detail.endCustomers.map((end) => (
                          <button
                            key={end.id}
                            type="button"
                            className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                            title={t("sheet.billable.openEnd", { name: end.name })}
                            onClick={() => onOpenEnd(end.id)}
                          >
                            <Badge variant="secondary" className="cursor-pointer hover:bg-accent/80">
                              {end.name}
                            </Badge>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="space-y-2">
                    <h3 className="font-heading text-sm font-semibold text-ink">
                      {t("sheet.billable.linesTitle")}
                    </h3>
                    <p className="text-xs text-muted-foreground">{t("sheet.billable.linesHelp")}</p>
                    <LinesGrid
                      key={detail.id}
                      compact
                      canEdit={canEdit}
                      endCustomers={state.endCustomers}
                      billables={state.billables}
                      fixed={{ billableCustomerId: detail.id }}
                      onChanged={onChanged}
                      onOpenEnd={onOpenEnd}
                    />
                  </section>

                  {canEdit && (
                    <MergeSection
                      party="billable"
                      fromId={detail.id}
                      fromName={detail.name}
                      options={otherBillables}
                      onMerged={(next) => {
                        onState(next);
                        onClose();
                      }}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>

        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("sheet.billable.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("sheet.billable.deleteBody", { name: detail?.name ?? "" })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => void remove()}>{t("common.delete")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
