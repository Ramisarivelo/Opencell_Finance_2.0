"use client";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { cutoffState, saveCutoff } from "../actions";
import type { ActionCode, Row } from "../core/types";
import { localizeMessage } from "./localize";

export type CutoffState = Awaited<ReturnType<typeof cutoffState>>;
export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

const AUTOSAVE_DELAY_MS = 1200;

/**
 * Brouillon d'un type d'écriture pour un mois de clôture, enregistré automatiquement : plus de
 * bouton « Enregistrer » ni de période verrouillée. Une seule sauvegarde à la fois ; les
 * modifications faites pendant l'envoi partent dans la boucle suivante avec la révision à jour.
 */
export function useCutoffDraft(action: ActionCode, month: string) {
  const t = useTranslations("cutoff");
  const [state, setState] = useState<CutoffState | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  /** Mois dont le brouillon est effectivement chargé (null pendant un changement de mois). */
  const [loadedMonth, setLoadedMonth] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);

  const rowsRef = useRef<Row[]>([]);
  const monthRef = useRef(month);
  const revisionRef = useRef(0);
  const dirtyRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef<Promise<void> | null>(null);
  const translate = useRef(t);
  translate.current = t;

  const flush = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    if (!dirtyRef.current) return Promise.resolve();
    const body = async () => {
      try {
        while (dirtyRef.current) {
          const snapshot = rowsRef.current;
          setStatus("saving");
          const next = await saveCutoff(action, monthRef.current, revisionRef.current, snapshot);
          revisionRef.current = next.revision;
          setState((s) => (s ? { ...s, revision: next.revision } : s));
          if (rowsRef.current === snapshot) dirtyRef.current = false;
        }
        setError("");
        setStatus("saved");
        setSavedAt(new Date());
      } catch (e) {
        setStatus("error");
        setError(localizeMessage(translate.current, e instanceof Error ? e.message : String(e)));
      }
    };
    const run = body().finally(() => {
      inFlight.current = null;
    });
    inFlight.current = run;
    return run;
  }, [action]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    let active = true;
    monthRef.current = month;
    rowsRef.current = [];
    revisionRef.current = 0;
    dirtyRef.current = false;
    setState(null);
    setRows([]);
    setError("");
    setStatus("idle");
    setLoading(true);
    setLoadedMonth(null);
    cutoffState(action, month)
      .then((next) => {
        if (!active) return;
        rowsRef.current = next.rows;
        revisionRef.current = next.revision;
        setState(next);
        setRows(next.rows);
        setLoadedMonth(month);
      })
      .catch((e) => {
        if (active) setError(localizeMessage(translate.current, e instanceof Error ? e.message : String(e)));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [action, month]);

  // Quitter la page n'abandonne pas les dernières modifications.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void flushRef.current();
    },
    [],
  );

  /**
   * Remplace les lignes et programme l'enregistrement. La forme fonction part de l'état courant :
   * une modification (ou un « annuler ») ne réécrit jamais ce que l'utilisateur a changé depuis.
   */
  const update = useCallback(
    (change: Row[] | ((current: Row[]) => Row[])) => {
      const next = typeof change === "function" ? change(rowsRef.current) : change;
      rowsRef.current = next;
      dirtyRef.current = true;
      setRows(next);
      setStatus("pending");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_DELAY_MS);
    },
    [flush],
  );

  /** Enregistre sans attendre le délai ; faux si des modifications n'ont pas pu partir. */
  const settle = useCallback(async () => {
    clearTimeout(timer.current);
    await flush();
    return !dirtyRef.current;
  }, [flush]);

  return {
    state,
    rows,
    loading,
    loadedMonth,
    error,
    status,
    savedAt,
    update,
    settle,
    /** Modifications pas encore enregistrées (en attente, en cours ou en échec). */
    dirty: status === "pending" || status === "saving" || status === "error",
  };
}
