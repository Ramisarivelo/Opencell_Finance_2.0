"use client";
import { DatabaseZap } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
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
import { useFormat } from "@/i18n/use-format";
import type { ActiveFaeValidation } from "../accruals";
import { validateFaeAction } from "../actions";
import { localizeMessage } from "./localize";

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
  const t = useTranslations("cutoff");
  const f = useFormat();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");

  async function validate() {
    setBusy(true);
    setError("");
    setConfirm(false);
    try {
      const result = await validateFaeAction(month, revision);
      toast.success(t("faeValidation.toast", { inserted: result.inserted, superseded: result.superseded }));
      onValidated();
    } catch (e) {
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("faeValidation.title")}</CardTitle>
        <CardDescription>
          {t.rich("faeValidation.description", {
            month: f.month(month, true),
            code: (chunks) => <code>{chunks}</code>,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {current ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="success">{t("faeValidation.validated")}</Badge>
            <span>
              {t("faeValidation.by", {
                user: current.validatedBy,
                when: new Date(current.validatedAt).toLocaleString(locale === "fr" ? "fr-FR" : "en-GB", {
                  timeZone: "Europe/Paris",
                }),
              })}
            </span>
            <Badge variant="info">{t("faeValidation.rows", { count: current.rows })}</Badge>
            <Badge variant="info">{t("faeValidation.ht", { amount: f.money(current.totalHt) })}</Badge>
            <Badge variant="info">{t("faeValidation.vat", { amount: f.money(current.totalVat) })}</Badge>
            <Badge variant="info">{t("faeValidation.ttc", { amount: f.money(current.totalTtc) })}</Badge>
            <Badge variant="secondary">
              {t("faeValidation.revision", { revision: current.draftRevision })}
            </Badge>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("faeValidation.none")}</p>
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
            {current ? t("faeValidation.validateAgain") : t("faeValidation.validate")}
          </Button>
          {dirty && <span className="text-sm text-muted-foreground">{t("hints.saveToValidate")}</span>}
          {!dirty && !canValidate && hint && <span className="text-sm text-muted-foreground">{hint}</span>}
        </div>
      </CardContent>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("faeValidation.confirmTitle", { month: f.month(month, true) })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("faeValidation.confirmBody", { count: current?.rows ?? 0 })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("faeValidation.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={validate}>{t("faeValidation.replace")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
