"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  RefreshEntry,
  RefreshErrorCode,
  StatusResult,
  TriggerResult,
} from "@/lib/integrations/powerbi/refresh";
import { publishBegin, publishChunk, publishCommit } from "../actions-publish";
import { chunk } from "../publish/lines";
import type { BeginInput, RevenueLineInput } from "../publish/repository";

export type StageState = "idle" | "active" | "done" | "error";

export type PublishState = {
  running: boolean;
  /** Publication Neon. */
  neon: StageState;
  sent: number;
  total: number;
  neonError: string | null;
  runId: string | null;
  superseded: number;
  /** Demande d'actualisation Power BI. */
  request: StageState;
  requestError: { code: RefreshErrorCode; detail: string | null } | null;
  /** Suivi de l'actualisation. */
  refresh: StageState;
  refreshEntry: RefreshEntry | null;
  simulated: boolean;
  timedOut: boolean;
};

const INITIAL: PublishState = {
  running: false,
  neon: "idle",
  sent: 0,
  total: 0,
  neonError: null,
  runId: null,
  superseded: 0,
  request: "idle",
  requestError: null,
  refresh: "idle",
  refreshEntry: null,
  simulated: false,
  timedOut: false,
};

export const POLL_MS = 4000;
/** Arrêt du suivi après 10 minutes : l'actualisation continue côté Power BI. */
export const POLL_MAX_MS = 10 * 60_000;

/** Publie vers Neon (blocs puis validation) et suit l'actualisation Power BI. */
export function usePublish() {
  const [state, setState] = useState<PublishState>(INITIAL);
  const alive = useRef(true);
  const timer = useRef<number | null>(null);
  const attempt = useRef<{ begin: BeginInput; lines: RevenueLineInput[] } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);
  const patch = useCallback((next: Partial<PublishState>) => {
    if (alive.current) setState((s) => ({ ...s, ...next }));
  }, []);

  const poll = useCallback(
    (requestId: string | null, startedAt: number) => {
      patch({ refresh: "active", timedOut: false });
      const tick = async () => {
        if (!alive.current) return;
        let result: StatusResult;
        try {
          result = (await (
            await fetch("/api/powerbi/refresh", { cache: "no-store" })
          ).json()) as StatusResult;
        } catch {
          result = { ok: false, code: "NETWORK", status: null, detail: null };
        }
        if (!alive.current) return;
        if (result.ok) {
          const entry =
            (requestId && result.recent.find((r) => r.requestId === requestId)) ||
            (!requestId ? result.latest : null) ||
            null;
          if (entry) {
            patch({ refreshEntry: entry });
            if (entry.state !== "inProgress") {
              patch({ refresh: entry.state === "completed" ? "done" : "error" });
              return;
            }
          }
        }
        if (Date.now() - startedAt > POLL_MAX_MS) {
          patch({ timedOut: true });
          return;
        }
        timer.current = window.setTimeout(tick, POLL_MS);
      };
      timer.current = window.setTimeout(tick, 1500);
    },
    [patch],
  );

  const requestRefresh = useCallback(async () => {
    patch({ request: "active", requestError: null, refresh: "idle", refreshEntry: null, timedOut: false });
    let result: TriggerResult;
    try {
      result = (await (await fetch("/api/powerbi/refresh", { method: "POST" })).json()) as TriggerResult;
    } catch {
      result = { ok: false, code: "NETWORK", status: null, detail: null };
    }
    if (!alive.current) return;
    if (!result.ok) {
      // « Déjà en cours » : l'actualisation demandée par un autre utilisateur est suivie telle quelle.
      if (result.code === "IN_PROGRESS") {
        patch({ request: "done", requestError: { code: "IN_PROGRESS", detail: result.detail } });
        poll(null, Date.now());
        return;
      }
      patch({ request: "error", requestError: { code: result.code, detail: result.detail } });
      return;
    }
    patch({ request: "done", simulated: result.simulated });
    poll(result.requestId, Date.now());
  }, [patch, poll]);

  const start = useCallback(
    async (begin: BeginInput, lines: RevenueLineInput[], refresh: boolean) => {
      attempt.current = { begin, lines };
      if (timer.current) window.clearTimeout(timer.current);
      setState({ ...INITIAL, running: true, neon: "active", total: lines.length, runId: begin.runId });
      try {
        await publishBegin(begin);
        let sent = 0;
        for (const part of chunk(lines)) {
          const res = await publishChunk(begin.runId, part);
          sent = res.received;
          patch({ sent });
        }
        const done = await publishCommit(begin.runId, lines.length);
        patch({ neon: "done", sent: lines.length, superseded: done.superseded });
      } catch (e) {
        patch({ neon: "error", running: false, neonError: e instanceof Error ? e.message : String(e) });
        return;
      }
      patch({ running: false });
      if (refresh) await requestRefresh();
    },
    [patch, requestRefresh],
  );

  /** Reprend la même publication (même identifiant : les blocs déjà reçus sont ignorés). */
  const retry = useCallback(
    (refresh: boolean) => {
      if (attempt.current) void start(attempt.current.begin, attempt.current.lines, refresh);
    },
    [start],
  );

  return { state, start, retry, requestRefresh, reset: () => setState(INITIAL) };
}
