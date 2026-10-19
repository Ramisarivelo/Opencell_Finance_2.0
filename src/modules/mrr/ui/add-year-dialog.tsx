"use client";

import { CalendarPlus, Info, Minus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useFormat } from "@/i18n/use-format";
import { defaultHorizon } from "../engine/actuals";
import { versionToContent } from "../engine/content";
import { addableYears, extendHorizonWithCarryOver, planLastYearRemoval } from "../engine/horizon";
import type { VersionData } from "../engine/model";
import { useAmounts } from "./use-amounts";

/**
 * Budget d'une année future : choix de l'année cible (les années intermédiaires sont créées),
 * rappel de la règle de report et retrait de la dernière année si elle est intacte.
 */
export function AddYearDialog({
  open,
  onOpenChange,
  data,
  busy,
  onAdd,
  onRemove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: VersionData;
  busy: boolean;
  onAdd: (year: number) => Promise<boolean>;
  onRemove: () => Promise<boolean>;
}) {
  const t = useTranslations("mrr.addYear");
  const f = useFormat();
  const { int } = useAmounts();
  const years = useMemo(() => addableYears(data.horizon), [data.horizon]);
  const [target, setTarget] = useState(years[0] ?? 0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: choix par défaut à l'ouverture seulement.
  useEffect(() => {
    if (open) setTarget(years[0] ?? 0);
  }, [open]);

  const content = useMemo(() => (open ? versionToContent(data) : null), [open, data]);
  const preview = useMemo(() => {
    if (!content || !years.includes(target)) return null;
    try {
      return extendHorizonWithCarryOver(content, target);
    } catch {
      return null;
    }
  }, [content, target, years]);
  const removal = useMemo(
    () => (content ? planLastYearRemoval(content, data.closingMonth) : null),
    [content, data.closingMonth],
  );
  const lastYear = Number(data.horizon.end.slice(0, 4));
  const baseYear = Number(defaultHorizon(data.closingMonth).end.slice(0, 4));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-4 overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">{t("title")}</DialogTitle>
          <DialogDescription>
            {t.rich("description", {
              end: f.month(data.horizon.end, true),
              b: (chunks) => <strong>{chunks}</strong>,
            })}
          </DialogDescription>
        </DialogHeader>

        {years.length === 0 ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground">{t("maxHorizon")}</p>
        ) : (
          <div className="space-y-3">
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium text-ink">{t("lastYear")}</legend>
              <div className="flex flex-wrap gap-1.5">
                {years.slice(0, 8).map((year) => (
                  <button
                    key={year}
                    type="button"
                    aria-pressed={target === year}
                    onClick={() => setTarget(year)}
                    className={
                      target === year
                        ? "figure h-9 rounded-md border border-brand bg-brand-tint/60 px-3.5 text-sm font-medium text-ink"
                        : "figure h-9 rounded-md border border-input bg-background px-3.5 text-sm text-ink-2 hover:bg-muted"
                    }
                  >
                    {year}
                  </button>
                ))}
              </div>
            </fieldset>
            {preview && (
              <div className="space-y-1.5 rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
                <p className="text-ink">
                  {t.rich("previewSummary", {
                    added: t("added", {
                      count: preview.addedYears.length,
                      years: preview.addedYears.join(", "),
                    }),
                    months: int(preview.addedMonths.length),
                    end: f.month(preview.horizon.end, true),
                    figure: (chunks) => <span className="figure">{chunks}</span>,
                  })}
                </p>
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden strokeWidth={1.8} />
                  <span>
                    {t.rich("carryOver", {
                      month: f.month(preview.sourceMonth, true),
                      lines: preview.carriedLines,
                      figure: (chunks) => <span className="figure">{chunks}</span>,
                    })}
                  </span>
                </p>
              </div>
            )}
          </div>
        )}

        {lastYear > baseYear && removal && (
          <div className="rounded-lg border px-3 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-ink">{t("removeTitle", { year: lastYear })}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {removal.ok ? t("removeOk", { year: lastYear, previous: lastYear - 1 }) : removal.reason}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!removal.ok || busy}
                onClick={async () => {
                  if (await onRemove()) onOpenChange(false);
                }}
              >
                <Minus aria-hidden /> {t("remove")}
              </Button>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("close")}
          </Button>
          <Button
            disabled={busy || !preview}
            onClick={async () => {
              if (await onAdd(target)) onOpenChange(false);
            }}
          >
            <CalendarPlus aria-hidden />
            {preview && preview.addedYears.length > 1
              ? t("addRange", { from: preview.addedYears[0], to: target })
              : t("addOne", { year: target })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
