"use client";
import { BookOpenCheck, FilePlus2, History } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { frDate, frMoney, frMonth, plural } from "@/lib/core/format";
import {
  detectPreviousFaeAction,
  type FaeLedgerLoad,
  type FaeLedgerStart,
  loadFaeFromLedgerAction,
} from "../actions";
import type { Row } from "../core/types";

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
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const detect = () =>
    guarded(async () => {
      setLoaded(null);
      setDetected(await detectPreviousFaeAction(month));
    });

  const load = () =>
    guarded(async () => {
      if (!detected?.previousMonth) return;
      const result = await loadFaeFromLedgerAction(detected.previousMonth);
      setLoaded(result);
      onStart(result.rows);
      toast.success(
        `${plural(result.rows.length, "ligne")} chargée${result.rows.length > 1 ? "s" : ""} depuis la FAE de ${frMonth(result.month, true)}.`,
      );
    });

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Point de départ de la FAE</CardTitle>
        <CardDescription>
          Générez la FAE du mois de clôture de zéro, ou en repartant de la dernière FAE présente dans le grand
          livre Pennylane (compte 706 / 4181 / 44587, journal SIT), puis ajustez les lignes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" disabled={disabled || busy || hasRows} onClick={onClear}>
            <FilePlus2 strokeWidth={1.8} />
            Partir de zéro
          </Button>
          <Button variant="secondary" disabled={disabled || busy || hasRows} onClick={detect}>
            <History strokeWidth={1.8} />
            {busy && !detected ? "Recherche…" : "Partir de la FAE précédente"}
          </Button>
          {hasRows && (
            <span className="text-sm text-muted-foreground">
              La grille contient déjà des lignes : videz-la pour changer de point de départ.
            </span>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {detected && !hasRows && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-sm">
            {detected.previousMonth ? (
              <>
                <BookOpenCheck className="size-4 text-success" strokeWidth={1.8} />
                <span>
                  Dernière FAE avant {frMonth(month, true)} :{" "}
                  <strong>{frMonth(detected.previousMonth, true)}</strong> (écriture du{" "}
                  {frDate(detected.previousDate)}).
                </span>
                <Button variant="secondary" disabled={busy} onClick={load}>
                  Charger ces lignes dans la grille
                </Button>
              </>
            ) : (
              <span className="text-muted-foreground">
                Aucune FAE trouvée dans le grand livre sur les {detected.probed} mois précédents : partez de
                zéro.
              </span>
            )}
          </div>
        )}
        {loaded && (
          <div className="space-y-2 border-t border-border pt-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-muted-foreground">
                Contrôle grand livre · FAE {frMonth(loaded.month, true)}
              </span>
              <Badge variant="info">
                {plural(loaded.lines, "ligne")} comptable{loaded.lines > 1 ? "s" : ""}
              </Badge>
              <Badge variant="info">HT 706 : {frMoney(loaded.totals.ht)}</Badge>
              <Badge variant="info">TVA 44587 : {frMoney(loaded.totals.vat)}</Badge>
              <Badge variant="info">TTC 4181 : {frMoney(loaded.totals.ttc)}</Badge>
              <Badge variant="secondary">{loaded.requests} appels Pennylane</Badge>
            </div>
            {loaded.issues.length > 0 && (
              <details>
                <summary className="cursor-pointer text-warning">
                  {plural(loaded.issues.length, "point")} à compléter dans la grille
                </summary>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                  {loaded.issues.slice(0, 50).map((issue) => (
                    <li key={issue}>{issue}</li>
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
