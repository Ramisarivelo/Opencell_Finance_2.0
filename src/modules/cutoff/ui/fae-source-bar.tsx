"use client";
import { Database, RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { lastDay } from "@/lib/core/dates";
import type { ActiveFaeValidation } from "../accruals";

export type LedgerStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded"; count: number }
  | { kind: "none" }
  | { kind: "skipped" }
  | { kind: "error"; message: string };

/**
 * Origine des FAE affichées : lecture du grand livre Pennylane (chargée par défaut quand la clôture est
 * vide) et génération déjà enregistrée dans Neon (`fae_accrual`), avec de quoi basculer de l'une à l'autre.
 */
export function FaeSourceBar({
  month,
  ledger,
  neon,
  busy,
  onReloadPennylane,
  onLoadNeon,
}: {
  month: string;
  ledger: LedgerStatus;
  neon: ActiveFaeValidation | null;
  busy: boolean;
  onReloadPennylane: () => void;
  onLoadNeon: () => void;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const locale = useLocale();
  const date = f.date(lastDay(month));
  const pennylane =
    ledger.kind === "loading"
      ? t("closing.accruals.source.pennylaneLoading", { date })
      : ledger.kind === "loaded"
        ? t("closing.accruals.source.pennylaneLoaded", { count: ledger.count, date })
        : ledger.kind === "none"
          ? t("closing.accruals.source.pennylaneNone", { date })
          : ledger.kind === "skipped"
            ? t("closing.accruals.source.pennylaneSkipped")
            : ledger.kind === "error"
              ? t("closing.accruals.source.pennylaneError", { error: ledger.message })
              : null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-5 py-3 text-sm">
      <span className="eyebrow text-muted-foreground">{t("closing.accruals.source.title")}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {pennylane && (
          <Badge variant={ledger.kind === "error" ? "danger" : ledger.kind === "loaded" ? "success" : "info"}>
            {pennylane}
          </Badge>
        )}
        <Badge variant={neon ? "success" : "warning"}>
          {neon
            ? t("closing.accruals.source.neonGenerated", {
                when: new Date(neon.validatedAt).toLocaleString(locale === "fr" ? "fr-FR" : "en-GB", {
                  timeZone: "Europe/Paris",
                }),
                user: neon.validatedBy,
                count: neon.rows,
              })
            : t("closing.accruals.source.neonNone")}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={onReloadPennylane}>
          <RefreshCw strokeWidth={1.8} className={ledger.kind === "loading" ? "animate-spin" : undefined} />
          {t("closing.accruals.source.reloadPennylane")}
        </Button>
        <Button variant="outline" size="sm" disabled={busy || !neon} onClick={onLoadNeon}>
          <Database strokeWidth={1.8} />
          {t("closing.accruals.source.loadNeon")}
        </Button>
      </div>
    </div>
  );
}
