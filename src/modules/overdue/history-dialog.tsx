"use client";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useFormat } from "@/i18n/use-format";
import { invoiceHistory } from "./actions";
import type { DateChange, OverdueRow } from "./types";

/** Journal d'une facture : qui a changé la date attendue, quand, et d'où elle venait. */
export function HistoryDialog({ row, onClose }: { row: OverdueRow | null; onClose: () => void }) {
  const t = useTranslations("overdue");
  const f = useFormat();
  const locale = useLocale();
  const dateTime = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "fr" ? "fr-FR" : "en-GB", {
        timeZone: "Europe/Paris",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    [locale],
  );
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
          <DialogTitle>{t("history.title", { number: row?.invoiceNumber ?? "" })}</DialogTitle>
          <DialogDescription>{t("history.description", { customer: row?.customer ?? "" })}</DialogDescription>
        </DialogHeader>
        {failed && <p className="text-sm text-destructive">{t("history.failed")}</p>}
        {!failed && changes === null && <Skeleton className="h-16 w-full" />}
        {changes?.length === 0 && <p className="text-sm text-muted-foreground">{t("history.empty")}</p>}
        <ol className="space-y-3">
          {changes?.map((change) => (
            <li key={change.id} className="rounded-lg border border-line bg-secondary/60 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="figure text-[13px] text-ink">
                  {f.date(change.previousDate)} → {f.date(change.newDate)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t("history.revision", { revision: change.revision })}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {change.origin === "rule"
                  ? t("history.byRule", { days: change.ruleDays ?? 0 })
                  : t("history.manual")}{" "}
                · {change.actor ?? t("history.unknownActor")} · {dateTime.format(new Date(change.changedAt))}
              </p>
            </li>
          ))}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
