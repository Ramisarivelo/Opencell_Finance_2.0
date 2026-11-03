"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { isIsoDate } from "@/lib/core/dates";
import { cn } from "@/lib/utils";
import { CELL_FIELD, useLatest } from "./shared";

/**
 * Cellules à édition en place du tableau des lignes. Chacune garde la saisie en cours (brouillon) tant que
 * l'enregistrement n'est pas terminé, puis reprend la valeur du serveur : en cas d'échec, la valeur
 * précédente revient d'elle-même. `onCommit` rend `true` si la valeur a été enregistrée.
 */

type CommonProps = {
  /** Nom accessible du contrôle (« Périodicité — SUIDF-FR-XXX »). */
  label: string;
  disabled?: boolean;
  className?: string;
  title?: string;
};

/** Texte ou nombre : enregistré à la sortie du champ ou à Entrée, seulement si la valeur a changé. */
export function CommitText({
  value,
  onCommit,
  placeholder,
  inputMode,
  align,
  label,
  disabled,
  className,
  title,
}: CommonProps & {
  value: string;
  placeholder?: string;
  inputMode?: "decimal" | "numeric";
  align?: "right";
  onCommit: (next: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);

  async function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(null);
      return;
    }
    if (draft === null) return;
    const sent = draft.trim();
    if (sent === value.trim()) {
      setDraft(null);
      return;
    }
    try {
      await onCommit(sent);
    } finally {
      // Une nouvelle saisie commencée pendant l'enregistrement est conservée.
      setDraft((current) => (current === draft ? null : current));
    }
  }

  return (
    <Input
      aria-label={label}
      title={title}
      disabled={disabled}
      inputMode={inputMode}
      placeholder={placeholder}
      className={cn("h-8 px-2 text-sm", align === "right" && "figure text-right", className)}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        else if (event.key === "Escape" && draft !== null) {
          // Annule la saisie sans fermer la fiche qui contient le tableau.
          event.stopPropagation();
          cancelled.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** Liste native : enregistrée dès le changement. */
export function CommitSelect({
  value,
  onCommit,
  children,
  label,
  disabled,
  className,
  title,
}: CommonProps & {
  value: string;
  children: ReactNode;
  onCommit: (next: string) => Promise<boolean>;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const sequence = useRef(0);

  return (
    <select
      aria-label={label}
      title={title}
      disabled={disabled}
      className={cn(CELL_FIELD, className)}
      value={pending ?? value}
      onChange={(event) => {
        const next = event.target.value;
        const mine = ++sequence.current;
        setPending(next);
        void onCommit(next).finally(() => {
          if (sequence.current === mine) setPending(null);
        });
      }}
    >
      {children}
    </select>
  );
}

const MIN_DATE = "1990-01-01";
const MAX_DATE = "2100-12-31";
/** Délai de repos avant l'enregistrement : la saisie au clavier produit des dates intermédiaires. */
const DATE_SETTLE_MS = 600;

const plausible = (value: string) => isIsoDate(value) && value >= MIN_DATE && value <= MAX_DATE;

/**
 * Date : enregistrée dès qu'une date complète est choisie (après un court repos, pour ne pas enregistrer
 * les dates intermédiaires de la saisie au clavier), ou immédiatement à la sortie du champ. Une saisie
 * incomplète est abandonnée ; un champ vidé efface la date.
 */
export function CommitDate({
  value,
  onCommit,
  onInvalid,
  label,
  disabled,
  className,
  title,
}: CommonProps & {
  /** Date ISO enregistrée, ou « » si absente. */
  value: string;
  onCommit: (next: string) => Promise<boolean>;
  /** Date saisie hors des bornes plausibles. */
  onInvalid: () => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const incomplete = useRef(false);
  const latest = useLatest({ value, onCommit, onInvalid });

  const save = useCallback(
    async (next: string) => {
      clearTimeout(timer.current);
      const current = latest.current;
      if (next === current.value) {
        setDraft(null);
        return;
      }
      if (next !== "" && !plausible(next)) {
        current.onInvalid();
        setDraft(null);
        return;
      }
      try {
        await current.onCommit(next);
      } finally {
        setDraft((existing) => (existing === next ? null : existing));
      }
    },
    [latest],
  );

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <Input
      type="date"
      aria-label={label}
      title={title}
      disabled={disabled}
      className={cn("figure h-8 px-2 text-sm", className)}
      value={draft ?? value}
      onChange={(event) => {
        const next = event.target.value;
        incomplete.current = event.target.validity.badInput;
        setDraft(next);
        clearTimeout(timer.current);
        if (next !== "" && plausible(next)) timer.current = setTimeout(() => void save(next), DATE_SETTLE_MS);
      }}
      onBlur={() => {
        clearTimeout(timer.current);
        if (draft === null) return;
        if (incomplete.current) {
          incomplete.current = false;
          setDraft(null);
          return;
        }
        void save(draft);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}
