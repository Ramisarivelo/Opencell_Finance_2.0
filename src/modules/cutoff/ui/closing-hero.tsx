"use client";
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { addMonths, lastDay } from "@/lib/core/dates";
import type { SaveStatus } from "./use-cutoff-draft";

/** Dernier mois qu'on peut clôturer aujourd'hui : le mois qui vient de se terminer. */
export function lastClosableMonth(): string {
  return addMonths(new Date().toISOString().slice(0, 7), -1);
}

/**
 * Bandeau d'une section : la date de clôture en grand (c'est l'information qui compte),
 * un sélecteur de période, l'état d'enregistrement et, quand une nouvelle clôture est due,
 * le raccourci pour la préparer.
 */
export function ClosingHero({
  eyebrow,
  month,
  latestMonth,
  disabled,
  onChange,
  status,
  savedAt,
  summary,
  actions,
}: {
  eyebrow: ReactNode;
  month: string;
  /** Dernière clôture qui contient des lignes, null s'il n'y en a aucune. */
  latestMonth: string | null;
  disabled: boolean;
  onChange: (month: string) => void;
  status: SaveStatus;
  savedAt: Date | null;
  summary?: ReactNode;
  actions?: ReactNode;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const next = addMonths(month, 1);
  const prepare = latestMonth !== null && month === latestMonth && next <= lastClosableMonth() ? next : null;
  const tag =
    latestMonth === null
      ? null
      : month === latestMonth
        ? { label: t("closing.hero.latest"), variant: "brand" as const }
        : month > latestMonth
          ? { label: t("closing.hero.new"), variant: "info" as const }
          : { label: t("closing.hero.past"), variant: "secondary" as const };

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4 md:p-5">
      <div className="min-w-0">
        <div className="eyebrow text-brand-text">{eyebrow}</div>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={t("closing.hero.previous")}
            onClick={() => onChange(addMonths(month, -1))}
          >
            <ChevronLeft strokeWidth={1.8} />
          </Button>
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">{t("closing.hero.closingOf")}</div>
            <div className="figure text-3xl font-bold leading-none tracking-tight text-ink">
              {f.date(lastDay(month))}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={t("closing.hero.next")}
            onClick={() => onChange(next)}
          >
            <ChevronRight strokeWidth={1.8} />
          </Button>
          {tag && <Badge variant={tag.variant}>{tag.label}</Badge>}
        </div>
        {summary && <div className="mt-2 text-sm text-muted-foreground">{summary}</div>}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-3">
        <SaveIndicator status={status} savedAt={savedAt} />
        <Input
          aria-label={t("closingMonth")}
          lang={f.lang}
          className="w-40"
          type="month"
          value={month}
          disabled={disabled}
          onChange={(e) => {
            if (e.target.value) onChange(e.target.value);
          }}
        />
        {prepare && (
          <Button variant="outline" disabled={disabled} onClick={() => onChange(prepare)}>
            {t("closing.hero.prepare", { month: f.month(prepare, true) })}
          </Button>
        )}
        {actions}
      </div>
    </div>
  );
}

function SaveIndicator({ status, savedAt }: { status: SaveStatus; savedAt: Date | null }) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  if (status === "idle") return null;
  const time = savedAt
    ? savedAt.toLocaleTimeString(f.lang === "fr" ? "fr-FR" : "en-GB", { hour: "2-digit", minute: "2-digit" })
    : "";
  return (
    <output
      className={`flex items-center gap-1.5 text-xs ${status === "error" ? "text-destructive" : "text-muted-foreground"}`}
    >
      {status === "saved" ? (
        <CircleCheck className="size-3.5 text-success" strokeWidth={1.8} />
      ) : status === "error" ? (
        <CircleAlert className="size-3.5" strokeWidth={1.8} />
      ) : (
        <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.8} />
      )}
      {status === "saved" ? t("closing.save.saved", { time }) : t(`closing.save.${status}`)}
    </output>
  );
}
