"use client";
import { DatabaseZap } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { frMoney, frMonth, plural } from "@/lib/core/format";
import type { ActiveFaeValidation } from "../accruals";
import { validateFaeAction } from "../actions";

/**
 * Validation de la FAE : écrit les accruals dans la table lue par Power BI
 * (`fae_accrual`), en remplaçant la validation précédente du mois.
 */
export function FaeValidationCard({
  month,
  revision,
  dirty,
  canValidate,
  hint,
  current,
  onValidated,
}: {
  month: string;
  revision: number;
  dirty: boolean;
  canValidate: boolean;
  hint: string | null;
  current: ActiveFaeValidation | null;
  onValidated: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");

  async function validate() {
    setBusy(true);
    setError("");
    setConfirm(false);
    try {
      const result = await validateFaeAction(month, revision);
      toast.success(
        `FAE validée : ${plural(result.inserted, "accrual")} écrit${result.inserted > 1 ? "s" : ""} pour Power BI` +
          (result.superseded
            ? ` (${plural(result.superseded, "ligne")} précédente${result.superseded > 1 ? "s" : ""} remplacée${result.superseded > 1 ? "s" : ""}).`
            : "."),
      );
      onValidated();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Validation de la FAE · accruals Power BI</CardTitle>
        <CardDescription>
          La validation écrit les accruals de {frMonth(month, true)} dans la table <code>fae_accrual</code> de
          la base, lue par Power BI pour mettre à jour les accruals de Fact_Revenue. Valider à nouveau le même
          mois remplace la validation précédente (conservée en historique).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {current ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="success">Validée</Badge>
            <span>
              par {current.validatedBy} le{" "}
              {new Date(current.validatedAt).toLocaleString("fr-FR", { timeZone: "Europe/Paris" })}
            </span>
            <Badge variant="info">{plural(current.rows, "ligne")}</Badge>
            <Badge variant="info">HT {frMoney(current.totalHt)}</Badge>
            <Badge variant="info">TVA {frMoney(current.totalVat)}</Badge>
            <Badge variant="info">TTC {frMoney(current.totalTtc)}</Badge>
            <Badge variant="secondary">brouillon rév. {current.draftRevision}</Badge>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Aucune validation active pour ce mois.</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            disabled={busy || dirty || !canValidate}
            onClick={() => (current ? setConfirm(true) : validate())}
          >
            <DatabaseZap strokeWidth={1.8} />
            {current ? "Valider à nouveau la FAE" : "Valider la FAE"}
          </Button>
          {dirty && (
            <span className="text-sm text-muted-foreground">Enregistrez le brouillon avant de valider.</span>
          )}
          {!dirty && !canValidate && hint && <span className="text-sm text-muted-foreground">{hint}</span>}
        </div>
      </CardContent>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remplacer la validation de {frMonth(month, true)} ?</AlertDialogTitle>
            <AlertDialogDescription>
              Les accruals actuellement actifs ({plural(current?.rows ?? 0, "ligne")}) seront marqués
              remplacés et Power BI ne lira plus que le nouveau jeu.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction onClick={validate}>Remplacer</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
