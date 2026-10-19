import "server-only";
import { type PowerBiConfig, powerBiConfig } from "@/lib/server/env";
import { powerBiFetch, resolveDatasetId } from "./client";

/**
 * Actualisation du modèle sémantique Power BI qui lit la table `billing_revenue_active` de Neon.
 * `POST …/refreshes` (202 + RequestId) puis `GET …/refreshes?$top=5` pour le suivi.
 * Le jeu de données est `POWERBI_BILLING_DATASET_ID` s'il est défini, sinon celui de la configuration.
 */

export type RefreshState = "inProgress" | "completed" | "failed" | "disabled" | "cancelled";

export type RefreshErrorCode =
  | "NOT_CONFIGURED"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "IN_PROGRESS"
  | "QUOTA"
  | "NOT_REFRESHABLE"
  | "NETWORK"
  | "HTTP";

export type RefreshEntry = {
  requestId: string | null;
  state: RefreshState;
  startTime: string | null;
  endTime: string | null;
  /** Détail d'erreur nettoyé (code + message tronqué), jamais le JSON brut. */
  error: string | null;
};

export type TriggerResult =
  | { ok: true; requestId: string | null; simulated: boolean }
  | { ok: false; code: RefreshErrorCode; status: number | null; detail: string | null };

export type StatusResult =
  | { ok: true; latest: RefreshEntry | null; recent: RefreshEntry[]; simulated: boolean }
  | { ok: false; code: RefreshErrorCode; status: number | null; detail: string | null };

type Fetcher = (
  config: PowerBiConfig,
  path: string,
  init?: RequestInit & { timeoutMs?: number },
) => Promise<Response>;
export type RefreshDeps = {
  config?: PowerBiConfig | null;
  fetcher?: Fetcher;
  datasetId?: string;
};

/** Correspondance du statut Power BI (« Unknown » = en cours tant qu'il n'y a pas de fin). */
export function mapRefreshStatus(status: unknown): RefreshState {
  switch (String(status ?? "")) {
    case "Completed":
      return "completed";
    case "Failed":
      return "failed";
    case "Disabled":
      return "disabled";
    case "Cancelled":
      return "cancelled";
    default:
      return "inProgress";
  }
}

/** Extrait le code et un message court de `serviceExceptionJson` sans exposer le JSON brut. */
export function safeServiceException(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let code = "";
  let message = "";
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    code = typeof parsed.errorCode === "string" ? parsed.errorCode : "";
    message = typeof parsed.errorDescription === "string" ? parsed.errorDescription : "";
  } catch {
    message = raw;
  }
  const clean = `${code}${code && message ? " : " : ""}${message}`
    .replace(/https?:\/\/\S+/g, "[url]")
    .replace(/(password|pwd|secret|token|key)\s*=\s*[^;\s]+/gi, "$1=[masqué]")
    .replace(/\s+/g, " ")
    .trim();
  return clean ? clean.slice(0, 300) : null;
}

function entry(raw: Record<string, unknown>): RefreshEntry {
  const state = mapRefreshStatus(raw.status);
  return {
    requestId: typeof raw.requestId === "string" ? raw.requestId : null,
    state,
    startTime: typeof raw.startTime === "string" ? raw.startTime : null,
    endTime: typeof raw.endTime === "string" ? raw.endTime : null,
    error: state === "failed" ? safeServiceException(raw.serviceExceptionJson) : null,
  };
}

async function errorBody(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

/** Classe une réponse d'erreur de l'API d'actualisation. */
export function classifyRefreshError(status: number, body: string): RefreshErrorCode {
  const text = body.toLowerCase();
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409 || /already.*(progress|running)|in progress|concurrent/.test(text)) return "IN_PROGRESS";
  if (status === 429 || /limit|quota|exceeded|too many/.test(text)) return "QUOTA";
  if (/not refreshable|isrefreshable|cannot be refreshed|not supported/.test(text)) return "NOT_REFRESHABLE";
  return "HTTP";
}

function detailOf(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string; message?: string } };
    const text = [parsed.error?.code, parsed.error?.message].filter(Boolean).join(" : ");
    return text ? text.slice(0, 300) : null;
  } catch {
    return null;
  }
}

/** Mode simulé : interdit sur Vercel et en production, pour les vérifications locales uniquement. */
export function fakeRefreshEnabled(): boolean {
  return (
    process.env.POWERBI_REFRESH_FAKE === "1" && !process.env.VERCEL && process.env.NODE_ENV !== "production"
  );
}
const fake = { startedAt: 0 };

async function context(deps: RefreshDeps) {
  const config = deps.config === undefined ? powerBiConfig() : deps.config;
  if (!config) return null;
  const configured = deps.datasetId ?? (process.env.POWERBI_BILLING_DATASET_ID?.trim() || undefined);
  return { config, datasetId: configured ?? (await resolveDatasetId(config)) };
}

export async function triggerRefresh(deps: RefreshDeps = {}): Promise<TriggerResult> {
  if (fakeRefreshEnabled()) {
    if (fake.startedAt && Date.now() - fake.startedAt < 6000)
      return { ok: false, code: "IN_PROGRESS", status: 409, detail: null };
    fake.startedAt = Date.now();
    return { ok: true, requestId: "fake-request", simulated: true };
  }
  const fetcher = deps.fetcher ?? powerBiFetch;
  let ctx: Awaited<ReturnType<typeof context>>;
  try {
    ctx = await context(deps);
  } catch (e) {
    return {
      ok: false,
      code: "NETWORK",
      status: null,
      detail: e instanceof Error ? e.message.slice(0, 300) : null,
    };
  }
  if (!ctx) return { ok: false, code: "NOT_CONFIGURED", status: null, detail: null };
  let response: Response;
  try {
    response = await fetcher(
      ctx.config,
      `/groups/${ctx.config.workspaceId}/datasets/${ctx.datasetId}/refreshes`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notifyOption: "NoNotification" }),
        timeoutMs: 30_000,
      },
    );
  } catch (e) {
    return {
      ok: false,
      code: "NETWORK",
      status: null,
      detail: e instanceof Error ? e.message.slice(0, 300) : null,
    };
  }
  if (response.status === 202 || response.ok) {
    const location = response.headers.get("Location");
    const requestId =
      response.headers.get("RequestId") ??
      response.headers.get("requestid") ??
      location?.split("/").pop() ??
      null;
    return { ok: true, requestId, simulated: false };
  }
  const body = await errorBody(response);
  return {
    ok: false,
    code: classifyRefreshError(response.status, body),
    status: response.status,
    detail: detailOf(body),
  };
}

export async function refreshStatus(deps: RefreshDeps = {}): Promise<StatusResult> {
  if (fakeRefreshEnabled()) {
    const age = fake.startedAt ? Date.now() - fake.startedAt : -1;
    const mk = (state: RefreshState): RefreshEntry => ({
      requestId: "fake-request",
      state,
      startTime: new Date(fake.startedAt).toISOString(),
      endTime: state === "inProgress" ? null : new Date().toISOString(),
      error: null,
    });
    const latest = age < 0 ? null : age < 5000 ? mk("inProgress") : mk("completed");
    return { ok: true, latest, recent: latest ? [latest] : [], simulated: true };
  }
  const fetcher = deps.fetcher ?? powerBiFetch;
  let ctx: Awaited<ReturnType<typeof context>>;
  try {
    ctx = await context(deps);
  } catch (e) {
    return {
      ok: false,
      code: "NETWORK",
      status: null,
      detail: e instanceof Error ? e.message.slice(0, 300) : null,
    };
  }
  if (!ctx) return { ok: false, code: "NOT_CONFIGURED", status: null, detail: null };
  let response: Response;
  try {
    response = await fetcher(
      ctx.config,
      `/groups/${ctx.config.workspaceId}/datasets/${ctx.datasetId}/refreshes?$top=5`,
      {
        timeoutMs: 30_000,
      },
    );
  } catch (e) {
    return {
      ok: false,
      code: "NETWORK",
      status: null,
      detail: e instanceof Error ? e.message.slice(0, 300) : null,
    };
  }
  if (!response.ok) {
    const body = await errorBody(response);
    return {
      ok: false,
      code: classifyRefreshError(response.status, body),
      status: response.status,
      detail: detailOf(body),
    };
  }
  const payload = (await response.json()) as { value?: Record<string, unknown>[] };
  const recent = (payload.value ?? []).map(entry);
  return { ok: true, latest: recent[0] ?? null, recent, simulated: false };
}
