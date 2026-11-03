"use client";

import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createLineAction, updateLineIdentityAction } from "../actions";
import { baseCodeOf, kindOfCode } from "../core/codes";
import {
  type BillableSummary,
  type BillingFrequency,
  type EndCustomerSummary,
  FREQUENCIES,
  LINE_KINDS,
  type LineIdentityInput,
  type LineKind,
  type LineRow,
} from "../core/types";
import { FIELD, orNull, useActionRunner } from "./shared";

type Form = {
  endCustomerId: string;
  kind: LineKind;
  longCode: string;
  projectCode: string;
  projectName: string;
  product: string;
  notes: string;
  frequency: BillingFrequency | "";
  firstBilling: string;
  billableId: string;
};

const EMPTY: Form = {
  endCustomerId: "",
  kind: "mrr",
  longCode: "",
  projectCode: "",
  projectName: "",
  product: "",
  notes: "",
  frequency: "",
  firstBilling: "",
  billableId: "",
};

function toForm(line: LineRow): Form {
  return {
    ...EMPTY,
    endCustomerId: line.endCustomerId,
    kind: line.kind,
    longCode: line.longCode,
    projectCode: line.projectCode ?? "",
    projectName: line.projectName ?? "",
    product: line.product,
    notes: line.notes ?? "",
  };
}

/**
 * Création ou modification de l'IDENTITÉ d'une ligne de facturation (client final, type, codes, projet, produit).
 * Les données de facturation (périodicité, première facturation, TVA, délai, client facturé, statut) se
 * modifient en place dans le tableau ; seule la création les propose, à titre facultatif.
 */
export function LineDialog({
  open,
  onOpenChange,
  line,
  endCustomers,
  billables,
  lockedEndCustomerId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ligne à modifier ; `null` = création. */
  line: LineRow | null;
  endCustomers: EndCustomerSummary[];
  billables: BillableSummary[];
  /** Client final imposé (création depuis sa fiche). */
  lockedEndCustomerId?: string;
  onSaved: (row: LineRow, created: boolean) => void;
}) {
  const t = useTranslations("clients");
  const run = useActionRunner();
  const [form, setForm] = useState<Form>(EMPTY);
  const [kindTouched, setKindTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const isEdit = line !== null;

  useEffect(() => {
    if (!open) return;
    setForm(line ? toForm(line) : { ...EMPTY, endCustomerId: lockedEndCustomerId ?? "" });
    setKindTouched(false);
  }, [open, line, lockedEndCustomerId]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // Le préfixe du code long (SU / PS) détermine le type tant que l'utilisateur ne l'a pas choisi.
  function setLongCode(value: string) {
    setForm((prev) => {
      const detected = kindOfCode(value);
      return { ...prev, longCode: value, kind: !kindTouched && detected ? detected : prev.kind };
    });
  }

  const baseCode = useMemo(() => baseCodeOf(form.longCode), [form.longCode]);
  const ready = form.endCustomerId !== "" && form.longCode.trim() !== "";

  async function submit() {
    if (!ready) return;
    const longCode = form.longCode.trim();
    const identity: LineIdentityInput = {
      endCustomerId: form.endCustomerId,
      kind: form.kind,
      longCode,
      projectCode: orNull(form.projectCode),
      projectName: orNull(form.projectName),
      product: form.product.trim(),
      notes: orNull(form.notes),
    };
    setBusy(true);
    if (line) {
      const result = await run(() => updateLineIdentityAction(line.id, identity));
      setBusy(false);
      if (!result.ok) return;
      toast.success(t("lineDialog.updated", { code: longCode }));
      onSaved(result.data, false);
      return;
    }
    const result = await run(() =>
      createLineAction({
        ...identity,
        ...(form.frequency ? { frequency: form.frequency } : {}),
        ...(form.firstBilling ? { firstBillingDate: form.firstBilling } : {}),
        ...(form.billableId ? { billableCustomerId: form.billableId } : {}),
      }),
    );
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("lineDialog.created", { code: longCode }));
    onSaved(result.data, true);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-4 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">
            {isEdit ? t("lineDialog.titleEdit") : t("lineDialog.titleNew")}
          </DialogTitle>
          <DialogDescription>
            {isEdit ? t("lineDialog.descriptionEdit") : t("lineDialog.descriptionNew")}
          </DialogDescription>
        </DialogHeader>

        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
            {t("lineDialog.endCustomer")}
            <select
              className={FIELD}
              required
              disabled={busy || (!isEdit && lockedEndCustomerId !== undefined)}
              value={form.endCustomerId}
              onChange={(event) => set("endCustomerId", event.target.value)}
            >
              <option value="">{t("lineDialog.endCustomerPlaceholder")}</option>
              {endCustomers.map((end) => (
                <option key={end.id} value={end.id}>
                  {end.name}
                </option>
              ))}
            </select>
            {endCustomers.length === 0 && (
              <span className="block font-normal text-muted-foreground">{t("lineDialog.noEndCustomer")}</span>
            )}
          </label>

          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("lineDialog.kind")}
            <select
              className={FIELD}
              disabled={busy}
              value={form.kind}
              onChange={(event) => {
                setKindTouched(true);
                set("kind", event.target.value as LineKind);
              }}
            >
              {LINE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`lineDialog.kinds.${kind}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("lineDialog.longCode")}
            <Input
              required
              disabled={busy}
              value={form.longCode}
              placeholder="SUIDF-FR-XXX"
              onChange={(event) => setLongCode(event.target.value)}
            />
            <span className="block font-normal text-muted-foreground">{t("lineDialog.longCodeHelp")}</span>
          </label>

          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("lineDialog.projectCode")}
            <Input
              disabled={busy}
              value={form.projectCode}
              placeholder={baseCode}
              onChange={(event) => set("projectCode", event.target.value)}
            />
            <span className="block font-normal text-muted-foreground">{t("lineDialog.projectCodeHelp")}</span>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("lineDialog.projectName")}
            <Input
              disabled={busy}
              value={form.projectName}
              onChange={(event) => set("projectName", event.target.value)}
            />
          </label>

          <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
            {t("lineDialog.product")}
            <Input
              disabled={busy}
              value={form.product}
              onChange={(event) => set("product", event.target.value)}
            />
          </label>

          {!isEdit && (
            <fieldset className="grid gap-3 rounded-md border border-border/60 p-3 sm:col-span-2 sm:grid-cols-3">
              <legend className="px-1 text-xs font-medium text-ink-2">{t("lineDialog.optional")}</legend>
              <label className="space-y-1 text-xs font-medium text-ink-2">
                {t("lineDialog.frequency")}
                <select
                  className={FIELD}
                  disabled={busy || form.kind === "ps"}
                  value={form.kind === "ps" ? "" : form.frequency}
                  onChange={(event) => set("frequency", event.target.value as BillingFrequency | "")}
                >
                  <option value="">—</option>
                  {FREQUENCIES.map((frequency) => (
                    <option key={frequency} value={frequency}>
                      {t(`frequencies.${frequency}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium text-ink-2">
                {t("lineDialog.firstBilling")}
                <Input
                  type="date"
                  disabled={busy}
                  value={form.firstBilling}
                  onChange={(event) => set("firstBilling", event.target.value)}
                />
              </label>
              <label className="space-y-1 text-xs font-medium text-ink-2">
                {t("lineDialog.billable")}
                <select
                  className={FIELD}
                  disabled={busy}
                  value={form.billableId}
                  onChange={(event) => set("billableId", event.target.value)}
                >
                  <option value="">{t("lineDialog.billableInherit")}</option>
                  {billables.map((billable) => (
                    <option key={billable.id} value={billable.id}>
                      {billable.name}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
          )}

          <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
            {t("lineDialog.notes")}
            <Textarea
              rows={2}
              disabled={busy}
              value={form.notes}
              onChange={(event) => set("notes", event.target.value)}
            />
          </label>

          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy || !ready}>
              {busy ? t("common.saving") : isEdit ? t("lineDialog.save") : t("lineDialog.create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
