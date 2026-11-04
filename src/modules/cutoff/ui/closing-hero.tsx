"use client";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  LoaderCircle,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useRef } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { addMonths, lastDay } from "@/lib/core/dates";
import { cn } from "@/lib/utils";
import type { SaveStatus } from "./use-cutoff-draft";

/** Dernier mois qu'on peut clôturer aujourd'hui : le mois qui vient de se terminer. */
export function lastClosableMonth(): string {
  return addMonths(new Date().toISOString().slice(0, 7), -1);
}

/**
 * En-tête d'un bloc de clôture, posé au-dessus de sa carte : numéro d'étape, titre, puis à droite
 * la date de clôture (l'information qui compte), son statut, l'état d'enregistrement et, quand une
 * nouvelle clôture est due, le raccourci pour la préparer.
 */
export function SectionHeader({
  step,
  title,
  subtitle,
  month,
  latestMonth,
  disabled,
  onChange,
  status,
  savedAt,
  summary,
}: {
  step: string;
  title: ReactNode;
  subtitle: ReactNode;
  month: string;
  /** Dernière clôture qui contient des lignes, null s'il n'y en a aucune. */
  latestMonth: string | null;
  disabled: boolean;
  onChange: (month: string) => void;
  status: SaveStatus;
  savedAt: Date | null;
  summary?: ReactNode;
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
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <div className="eyebrow flex items-center gap-2 text-brand-text">
          <span className="figure flex size-5 items-center justify-center rounded-full bg-brand-tint text-[10px] text-brand-text">
            {step}
          </span>
          {subtitle}
        </div>
        <h2 className="mt-1.5 font-heading text-xl font-bold tracking-tight text-ink">{title}</h2>
        {summary && <p className="mt-0.5 text-sm text-muted-foreground">{summary}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <SaveIndicator status={status} savedAt={savedAt} />
        {tag && <Badge variant={tag.variant}>{tag.label}</Badge>}
        <ClosingPicker month={month} disabled={disabled} onChange={onChange} />
        {prepare && (
          <Button variant="outline" disabled={disabled} onClick={() => onChange(prepare)}>
            {t("closing.hero.prepare", { month: f.month(prepare, true) })}
            <ChevronRight strokeWidth={1.8} />
          </Button>
        )}
      </div>
    </header>
  );
}

/** Sélecteur de clôture : mois précédent / date de clôture en toutes lettres / mois suivant. */
function ClosingPicker({
  month,
  disabled,
  onChange,
}: {
  month: string;
  disabled: boolean;
  onChange: (month: string) => void;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const input = useRef<HTMLInputElement>(null);
  const day = lastDay(month).slice(8, 10);
  return (
    <div className="glass flex h-11 items-stretch overflow-hidden rounded-lg">
      <button
        type="button"
        disabled={disabled}
        aria-label={t("closing.hero.previous")}
        title={t("closing.hero.previous")}
        onClick={() => onChange(addMonths(month, -1))}
        className="flex w-9 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-ink disabled:opacity-50"
      >
        <ChevronLeft className="size-4" strokeWidth={1.8} />
      </button>
      <label
        className={cn(
          "relative flex cursor-pointer items-center gap-2.5 border-x border-border px-3.5 transition-colors hover:bg-accent",
          disabled && "pointer-events-none opacity-60",
        )}
      >
        <CalendarDays className="size-4 text-brand" strokeWidth={1.8} />
        <span className="flex flex-col leading-none">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t("closing.hero.closingOf")}
          </span>
          <span className="figure mt-1 text-[15px] font-semibold text-ink">
            {day} {f.month(month, true)}
          </span>
        </span>
        <input
          ref={input}
          type="month"
          lang={f.lang}
          aria-label={t("closingMonth")}
          value={month}
          disabled={disabled}
          onClick={() => input.current?.showPicker?.()}
          onChange={(e) => {
            if (e.target.value) onChange(e.target.value);
          }}
          className="absolute inset-0 cursor-pointer opacity-0"
        />
      </label>
      <button
        type="button"
        disabled={disabled}
        aria-label={t("closing.hero.next")}
        title={t("closing.hero.next")}
        onClick={() => onChange(addMonths(month, 1))}
        className="flex w-9 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-ink disabled:opacity-50"
      >
        <ChevronRight className="size-4" strokeWidth={1.8} />
      </button>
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
      className={cn(
        "flex items-center gap-1.5 text-xs",
        status === "error" ? "text-destructive" : "text-muted-foreground",
      )}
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
