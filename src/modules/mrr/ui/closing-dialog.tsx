"use client";

import { ArrowRight, Info, Loader2, TriangleAlert } from "lucide-react";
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
import { frMonth } from "@/lib/core/format";
import type { VersionData } from "../engine/model";
import type { previewClosingChange } from "../server/actions";
import { eur, ProjectText } from "./format";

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
          active && setPreview({ ok: false, message: e instanceof Error ? e.message : "Aperçu impossible." }),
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
          <DialogTitle className="font-heading text-lg font-semibold text-ink">
            Changer le mois de clôture
          </DialogTitle>
          <DialogDescription>
            Clôture actuelle : <strong>{frMonth(data.closingMonth, true)}</strong>. La limite entre mois réels
            et prévisionnels se déplace ; le changement est enregistré dans le journal.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-1">
          <label htmlFor="mrr-closing-month" className="text-sm font-medium text-ink">
            Nouveau mois de clôture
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
          <p>
            <strong className="text-ink-2">Règle.</strong> Clôture repoussée : les mois ajoutés deviennent
            réels et sont recalculés depuis Fact_Revenue — les prévisions déjà saisies sur ces mois sont
            remplacées par les factures. Clôture avancée : les mois retirés redeviennent prévisionnels et
            modifiables, leurs valeurs sont conservées.
          </p>
        </div>

        {loading && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Calcul de l'impact…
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
              {preview.becomesActual.length} mois deviennent réels :{" "}
              <span className="text-ink-2">{preview.becomesActual.map((m) => frMonth(m)).join(", ")}</span>
            </p>
            {preview.overwrittenCount + preview.psReplaced === 0 ? (
              <p className="text-muted-foreground">
                Aucune prévision saisie sur ces mois : rien n'est remplacé.
              </p>
            ) : (
              <div className="space-y-2 rounded-md bg-warning-tint/70 p-2.5">
                <p className="flex items-start gap-2 font-medium text-warning">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    {preview.overwrittenCount} valeur(s) de prévision et {preview.psReplaced} ligne(s) PS
                    prévisionnelle(s) seront remplacées par les factures.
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
                      <span className="text-muted-foreground">{frMonth(o.month)}</span>
                      <span className="figure ml-auto flex items-center gap-1">
                        {eur(o.before)} <ArrowRight className="size-3" aria-hidden /> {eur(o.after)}
                      </span>
                    </li>
                  ))}
                </ul>
                {preview.overwrittenCount > 12 && (
                  <p className="text-xs text-muted-foreground">
                    … et {preview.overwrittenCount - 12} autre(s) (détail dans le journal).
                  </p>
                )}
                <label className="flex items-start gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    className="mt-1 accent-[var(--brand)]"
                    checked={ack}
                    onChange={(e) => setAck(e.target.checked)}
                  />
                  Je comprends que ces prévisions seront remplacées par les montants facturés.
                </label>
              </div>
            )}
            {preview.addedLines > 0 && (
              <p className="text-xs text-muted-foreground">
                {preview.addedLines} ligne(s) facturée(s) absente(s) du MRR seront ajoutées.
              </p>
            )}
          </div>
        )}
        {preview?.ok && preview.direction === "earlier" && (
          <div className="rounded-lg border p-3 text-sm">
            <p className="font-medium text-ink">
              {preview.becomesForecast.length} mois redeviennent prévisionnels :{" "}
              <span className="text-ink-2">{preview.becomesForecast.map((m) => frMonth(m)).join(", ")}</span>
            </p>
            <p className="mt-1 text-muted-foreground">
              Leurs valeurs actuelles sont conservées comme point de départ et deviennent modifiables.
            </p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Annuler
          </Button>
          <Button
            disabled={!canConfirm}
            onClick={async () => {
              if (await onConfirm(closing)) onOpenChange(false);
            }}
          >
            {busy ? "Enregistrement…" : "Changer la clôture"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
