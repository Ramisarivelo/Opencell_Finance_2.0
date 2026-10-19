"use client";

import { CalendarPlus, Info, Minus } from "lucide-react";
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
import { frMonth } from "@/lib/core/format";
import { defaultHorizon } from "../engine/actuals";
import { versionToContent } from "../engine/content";
import { addableYears, extendHorizonWithCarryOver, planLastYearRemoval } from "../engine/horizon";
import type { VersionData } from "../engine/model";
import { int } from "./format";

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
          <DialogTitle className="font-heading text-lg font-semibold text-ink">
            Budget d'une année future
          </DialogTitle>
          <DialogDescription>
            L'horizon va aujourd'hui jusqu'à <strong>{frMonth(data.horizon.end, true)}</strong>. Ajoutez
            l'année suivante, ou sautez plusieurs années : les années intermédiaires sont créées.
          </DialogDescription>
        </DialogHeader>

        {years.length === 0 ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
            L'horizon a atteint sa durée maximale (dix ans).
          </p>
        ) : (
          <div className="space-y-3">
            <fieldset className="space-y-1.5">
              <legend className="text-sm font-medium text-ink">Dernière année du budget</legend>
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
                  {preview.addedYears.length === 1
                    ? `L'année ${preview.addedYears[0]} est ajoutée`
                    : `Les années ${preview.addedYears.join(", ")} sont ajoutées`}
                  {" : "}
                  <span className="figure">{int(preview.addedMonths.length)}</span> mois de prévision, jusqu'à{" "}
                  {frMonth(preview.horizon.end, true)}.
                </p>
                <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden strokeWidth={1.8} />
                  <span>
                    Chaque ligne, dans tous les scénarios, reprend le MRR de{" "}
                    {frMonth(preview.sourceMonth, true)} sur tous les mois ajoutés (
                    <span className="figure">{int(preview.carriedLines)}</span> ligne
                    {preview.carriedLines > 1 ? "s" : ""} active{preview.carriedLines > 1 ? "s" : ""} ; une
                    ligne à 0 reste à 0). Les Professional Services ne sont pas reportés : ils ne sont pas
                    récurrents. Tout est modifiable.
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
                <p className="font-medium text-ink">Retirer {lastYear}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {removal.ok
                    ? `${lastYear} est intacte (report de décembre ${lastYear - 1}, aucun PS) : elle peut être retirée.`
                    : removal.reason}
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
                <Minus aria-hidden /> Retirer
              </Button>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Fermer
          </Button>
          <Button
            disabled={busy || !preview}
            onClick={async () => {
              if (await onAdd(target)) onOpenChange(false);
            }}
          >
            <CalendarPlus aria-hidden />
            {preview && preview.addedYears.length > 1
              ? `Ajouter ${preview.addedYears[0]} à ${target}`
              : `Ajouter l'année ${target}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
