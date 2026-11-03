"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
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
import { saveLineAction } from "../actions";
import {
  type BillingFrequency,
  type BillingLine,
  FREQUENCIES,
  LINE_KINDS,
  LINE_STATUSES,
  type LineKind,
  type LineStatus,
} from "../core/types";
import { FIELD, intOrNull, orNull, vatInput } from "./shared";

/** Création ou modification d'une ligne de facturation de référence d'un client. */
export function LineDialog({
  open,
  onOpenChange,
  customerId,
  line,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerId: string;
  /** `null` = nouvelle ligne. */
  line: BillingLine | null;
  onSaved: () => void;
}) {
  const t = useTranslations("clients");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<LineKind>("mrr");
  const [projectCode, setProjectCode] = useState("");
  const [projectName, setProjectName] = useState("");
  const [product, setProduct] = useState("");
  const [frequency, setFrequency] = useState<BillingFrequency | "">("");
  const [vat, setVat] = useState("");
  const [firstBilling, setFirstBilling] = useState("");
  const [delay, setDelay] = useState("");
  const [category, setCategory] = useState("");
  const [deal, setDeal] = useState("");
  const [status, setStatus] = useState<LineStatus>("active");
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (!open) return;
    setKind(line?.kind ?? "mrr");
    setProjectCode(line?.projectCode ?? "");
    setProjectName(line?.projectName ?? "");
    setProduct(line?.product ?? "");
    setFrequency(line?.frequency ?? "");
    setVat(vatInput(line?.vatRate));
    setFirstBilling(line?.firstBillingDate ?? "");
    setDelay(line?.paymentDelayDays?.toString() ?? "");
    setCategory(line?.revenueCategory ?? "");
    setDeal(line?.dealStatus ?? "");
    setStatus(line?.status ?? "active");
    setNotes(line?.notes ?? "");
  }, [open, line]);

  async function save() {
    setBusy(true);
    const result = await saveLineAction(
      customerId,
      line?.id ?? null,
      {
        kind,
        projectCode,
        projectName: orNull(projectName),
        product,
        frequency: frequency === "" ? null : frequency,
        vatRate: orNull(vat),
        firstBillingDate: firstBilling === "" ? null : firstBilling,
        paymentDelayDays: intOrNull(delay),
        revenueCategory: orNull(category),
        dealStatus: orNull(deal),
        status,
        notes: orNull(notes),
      },
      line?.updatedAt ?? null,
    );
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(t("sheet.lines.saved"));
    onOpenChange(false);
    onSaved();
  }

  const d = "sheet.lines.dialog";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-4 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">
            {t(line ? `${d}.titleEdit` : `${d}.titleNew`)}
          </DialogTitle>
          <DialogDescription>{t(`${d}.description`)}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.kind`)}
            <select className={FIELD} value={kind} onChange={(e) => setKind(e.target.value as LineKind)}>
              {LINE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.status`)}
            <select
              className={FIELD}
              value={status}
              onChange={(e) => setStatus(e.target.value as LineStatus)}
            >
              {LINE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`lineStatus.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.projectCode`)}
            <Input value={projectCode} onChange={(e) => setProjectCode(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.projectName`)}
            <Input value={projectName} onChange={(e) => setProjectName(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.product`)}
            <Input value={product} onChange={(e) => setProduct(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.revenueCategory`)}
            <Input value={category} onChange={(e) => setCategory(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.frequency`)}
            <select
              className={FIELD}
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as BillingFrequency | "")}
            >
              <option value="">{t(`${d}.frequencyNone`)}</option>
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {t(`frequencies.${f}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.firstBilling`)}
            <Input type="date" value={firstBilling} onChange={(e) => setFirstBilling(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.vat`)}
            <Input inputMode="decimal" value={vat} onChange={(e) => setVat(e.target.value)} />
            <span className="block font-normal text-muted-foreground">{t(`${d}.vatHelp`)}</span>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.delay`)}
            <Input inputMode="numeric" value={delay} onChange={(e) => setDelay(e.target.value)} />
            <span className="block font-normal text-muted-foreground">{t(`${d}.delayHelp`)}</span>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t(`${d}.dealStatus`)}
            <Input value={deal} onChange={(e) => setDeal(e.target.value)} />
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
            {t(`${d}.notes`)}
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {t("sheet.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t("sheet.saving") : t(`${d}.save`)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
