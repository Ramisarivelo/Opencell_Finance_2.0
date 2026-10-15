"use client";
import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { frDate } from "@/lib/core/format";
import { invoiceHistory } from "./actions";
import type { DateChange, OverdueRow } from "./types";

const dateTime = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Journal d'une facture : qui a changé la date attendue, quand, et d'où elle venait. */
export function HistoryDialog({ row, onClose }: { row: OverdueRow | null; onClose: () => void }) {
  const [changes, setChanges] = useState<DateChange[] | null>(null);
  const [failed, setFailed] = useState(false);
  const invoiceId = row?.invoiceId;
  useEffect(() => {
    if (!invoiceId) return;
    let alive = true;
    setChanges(null);
    setFailed(false);
    invoiceHistory(invoiceId)
      .then((result) => alive && setChanges(result))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [invoiceId]);
  return (
    <Dialog open={!!row} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Historique · {row?.invoiceNumber}</DialogTitle>
          <DialogDescription>{row?.customer}. Chaque validation est journalisée.</DialogDescription>
        </DialogHeader>
        {failed && <p className="text-sm text-destructive">Historique indisponible. Réessayez.</p>}
        {!failed && changes === null && <Skeleton className="h-16 w-full" />}
        {changes?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Aucune validation : la date attendue n’a jamais été validée.
          </p>
        )}
        <ol className="space-y-3">
          {changes?.map((change) => (
            <li key={change.id} className="rounded-lg border border-line bg-secondary/60 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="figure text-[13px] text-ink">
                  {frDate(change.previousDate)} → {frDate(change.newDate)}
                </span>
                <span className="text-xs text-muted-foreground">révision {change.revision}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {change.origin === "rule" ? `Échéance + ${change.ruleDays} jours` : "Saisie manuelle"} ·{" "}
                {change.actor ?? "inconnu"} · {dateTime.format(new Date(change.changedAt))}
              </p>
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
