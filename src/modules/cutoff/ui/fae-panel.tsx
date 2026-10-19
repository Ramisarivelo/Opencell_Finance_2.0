"use client";
import { BookOpenCheck, FilePlus2, History } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useFormat } from "@/i18n/use-format";
import {
  detectPreviousFaeAction,
  type FaeLedgerLoad,
  type FaeLedgerStart,
  loadFaeFromLedgerAction,
} from "../actions";
import type { Row } from "../core/types";
import { localizeMessage } from "./localize";

/**
 * Point de départ de la FAE : grille vide, ou dernière FAE publiée dans le grand
 * livre Pennylane (fin de mois la plus récente avant la clôture), à ajuster ensuite.
 */
export function FaePanel({
  month,
  hasRows,
  disabled,
  onStart,
  onClear,
}: {
  month: string;
  hasRows: boolean;
  disabled: boolean;
  onStart: (rows: Row[]) => void;
  onClear: () => void;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [detected, setDetected] = useState<FaeLedgerStart | null>(null);
  const [loaded, setLoaded] = useState<FaeLedgerLoad | null>(null);

  async function guarded(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  const detect = () =>
    guarded(async () => {
      setLoaded(null);
      setDetected(await detectPreviousFaeAction(month));
    });

  // La FAE de la clôture elle-même : lecture seule du grand livre, possible même si l'écriture existe déjà.
  const loadCurrent = () =>
    guarded(async () => {
      const result = await loadFaeFromLedgerAction(month);
      setDetected(null);
      setLoaded(result);
      if (!result.rows.length) {
        toast.info(t("fae.currentNone", { month: f.month(month, true) }));
        return;
      }
      onStart(result.rows);
      toast.success(t("fae.loaded", { count: result.rows.length, month: f.month(result.month, true) }));
    });

  const load = () =>
    guarded(async () => {
      if (!detected?.previousMonth) return;
      const result = await loadFaeFromLedgerAction(detected.previousMonth);
      setLoaded(result);
      onStart(result.rows);
      toast.success(t("fae.loaded", { count: result.rows.length, month: f.month(result.month, true) }));
    });

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("fae.title")}</CardTitle>
        <CardDescription>{t("fae.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" disabled={disabled || busy || hasRows} onClick={onClear}>
            <FilePlus2 strokeWidth={1.8} />
            {t("fae.fromScratch")}
          </Button>
          <Button variant="secondary" disabled={disabled || busy} onClick={loadCurrent}>
            <BookOpenCheck strokeWidth={1.8} />
            {t("fae.fromCurrent")}
          </Button>
          <Button variant="secondary" disabled={disabled || busy} onClick={detect}>
            <History strokeWidth={1.8} />
            {busy && !detected ? t("fae.searching") : t("fae.fromPrevious")}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {detected && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-sm">
            {detected.previousMonth ? (
              <>
                <BookOpenCheck className="size-4 text-success" strokeWidth={1.8} />
                <span>
                  {t.rich("fae.previousFound", {
                    month: f.month(month, true),
                    previous: f.month(detected.previousMonth, true),
                    date: f.date(detected.previousDate),
                    strong: (chunks) => <strong>{chunks}</strong>,
                  })}
                </span>
                <Button variant="secondary" disabled={busy} onClick={load}>
                  {t("fae.load")}
                </Button>
              </>
            ) : (
              <span className="text-muted-foreground">{t("fae.none", { probed: detected.probed })}</span>
            )}
          </div>
        )}
        {loaded && (
          <div className="space-y-2 border-t border-border pt-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-muted-foreground">
                {t("fae.ledgerControl", { month: f.month(loaded.month, true) })}
              </span>
              <Badge variant="info">{t("fae.ledgerLines", { count: loaded.lines })}</Badge>
              <Badge variant="info">{t("fae.ht", { amount: f.money(loaded.totals.ht) })}</Badge>
              <Badge variant="info">{t("fae.vat", { amount: f.money(loaded.totals.vat) })}</Badge>
              <Badge variant="info">{t("fae.ttc", { amount: f.money(loaded.totals.ttc) })}</Badge>
              <Badge variant="secondary">{t("fae.requests", { count: loaded.requests })}</Badge>
            </div>
            {loaded.issues.length > 0 && (
              <details>
                <summary className="cursor-pointer text-warning">
                  {t("fae.issues", { count: loaded.issues.length })}
                </summary>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                  {loaded.issues.slice(0, 50).map((issue) => (
                    <li key={issue}>{localizeMessage(t, issue)}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
