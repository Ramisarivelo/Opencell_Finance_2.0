"use client";

import { ArrowRight, Info, Loader2, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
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
import { addMonths } from "@/lib/core/dates";
import type { VersionData } from "../engine/model";
import type { previewClosingChange } from "../server/actions";
import { ProjectText } from "./format";
import { useAmounts } from "./use-amounts";

type Preview = Awaited<ReturnType<typeof previewClosingChange>>;

/**
 * Changement du mois de clôture d'un brouillon. Règle affichée : repousser la clôture rend
 * réels les mois intermédiaires (recalculés depuis Fact_Revenue, les valeurs de prévision saisies
 * sont remplacées) ; l'avancer rend ces mois à la prévision, valeurs conservées.
 */
export function ClosingDialog({
  open,
  onOpenChange,
  data,
  busy,
  onPreview,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: VersionData;
  busy: boolean;
  onPreview: (closing: string) => Promise<Preview>;
  onConfirm: (closing: string) => Promise<boolean>;
}) {
  const t = useTranslations("mrr.closing");
  const { f, eur } = useAmounts();
  const [closing, setClosing] = useState(data.closingMonth);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [ack, setAck] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: réinitialisation à l'ouverture seulement.
  useEffect(() => {
    if (open) {
      setClosing(data.closingMonth);
      setPreview(null);
      setAck(false);
    }
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `onPreview` est recréé à chaque rendu parent.
  useEffect(() => {
    if (!open || !/^\d{4}-\d{2}$/.test(closing) || closing === data.closingMonth) {
      setPreview(null);
      return;
    }
    let active = true;
    setLoading(true);
    setAck(false);
    onPreview(closing)
      .then((result) => active && setPreview(result))
      .catch(
        (e) =>
          active && setPreview({ ok: false, message: e instanceof Error ? e.message : t("previewFailed") }),
      )
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [closing, open, data.closingMonth]);

  const needsAck = preview?.ok === true && preview.overwrittenCount + preview.psReplaced > 0;
  const canConfirm =
    preview?.ok === true && preview.direction !== "same" && (!needsAck || ack) && !loading && !busy;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-4 overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">{t("title")}</DialogTitle>
          <DialogDescription>
            {t.rich("current", {
              month: f.month(data.closingMonth, true),
              b: (chunks) => <strong>{chunks}</strong>,
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <label htmlFor="mrr-closing-month" className="text-sm font-medium text-ink">
            {t("newLabel")}
          </label>
          <Input
            id="mrr-closing-month"
            type="month"
            value={closing}
            min={addMonths(data.horizon.start, 1)}
            onChange={(e) => setClosing(e.target.value)}
          />
        </div>

        <div className="flex items-start gap-2 rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden strokeWidth={1.8} />
          <p>{t.rich("rule", { b: (chunks) => <strong className="text-ink-2">{chunks}</strong> })}</p>
        </div>

        {loading && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> {t("loading")}
          </p>
        )}
        {preview && !preview.ok && (
          <p role="alert" className="rounded-md bg-danger-tint p-3 text-sm text-destructive">
            {preview.message}
          </p>
        )}
        {preview?.ok && preview.direction === "later" && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="font-medium text-ink">
              {t("becomesActual", {
                count: preview.becomesActual.length,
                months: preview.becomesActual.map((m) => f.month(m)).join(", "),
              })}
            </p>
            {preview.overwrittenCount + preview.psReplaced === 0 ? (
              <p className="text-muted-foreground">{t("nothingReplaced")}</p>
            ) : (
              <div className="space-y-2 rounded-md bg-warning-tint/70 p-2.5">
                <p className="flex items-start gap-2 font-medium text-warning">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    {t("replaced", { overwritten: preview.overwrittenCount, ps: preview.psReplaced })}
                  </span>
                </p>
                <ul className="max-h-40 space-y-1 overflow-y-auto text-xs">
                  {preview.overwritten.slice(0, 12).map((o) => (
                    <li
                      key={`${o.scenario}${o.client}${o.projectCode}${o.product}${o.month}`}
                      className="flex flex-wrap items-center gap-x-2"
                    >
                      <span className="font-medium text-ink">{o.client}</span>
                      <ProjectText
                        code={o.projectCode}
                        name={o.projectName}
                        className="text-muted-foreground"
                      />
                      <span className="text-muted-foreground">{f.month(o.month)}</span>
                      <span className="figure ml-auto flex items-center gap-1">
                        {eur(o.before)} <ArrowRight className="size-3" aria-hidden /> {eur(o.after)}
                      </span>
                    </li>
                  ))}
                </ul>
                {preview.overwrittenCount > 12 && (
                  <p className="text-xs text-muted-foreground">
                    {t("andMore", { count: preview.overwrittenCount - 12 })}
                  </p>
                )}
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="mt-1 accent-[var(--brand)]"
                    checked={ack}
                    onChange={(e) => setAck(e.target.checked)}
                  />
                  {t("ack")}
                </label>
              </div>
            )}
            {preview.addedLines > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("addedLines", { count: preview.addedLines })}
              </p>
            )}
          </div>
        )}
        {preview?.ok && preview.direction === "earlier" && (
          <div className="rounded-lg border p-3 text-sm">
            <p className="font-medium text-ink">
              {t("becomesForecast", {
                count: preview.becomesForecast.length,
                months: preview.becomesForecast.map((m) => f.month(m)).join(", "),
              })}
            </p>
            <p className="mt-1 text-muted-foreground">{t("kept")}</p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button
            disabled={!canConfirm}
            onClick={async () => {
              if (await onConfirm(closing)) onOpenChange(false);
            }}
          >
            {busy ? t("saving") : t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
