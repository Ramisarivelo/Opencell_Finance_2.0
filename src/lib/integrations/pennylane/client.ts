import "server-only";
import { type PennylaneConfig, pennylaneConfig } from "@/lib/server/env";

/**
 * Client HTTP Pennylane API v2 (port de `integrations/pennylane/client.py`).
 *
 * Ne connaît aucune règle PCA/FAE/AAE/CCA/FNP : transport, garde-fous et
 * pagination uniquement. Les messages d'erreur n'exposent jamais le jeton.
 */

const HTTP_USER_MESSAGES: Record<number, string> = {
  400: "Requête ou filtre Pennylane invalide.",
  401: "Token Pennylane absent, expiré ou invalide.",
  403: "Scope API ou accès à la société Pennylane insuffisant.",
  404: "Ressource Pennylane inexistante.",
  409: "Conflit ou doublon distant dans Pennylane.",
  429: "Limite API Pennylane atteinte ; réessayez plus tard.",
};

export function httpUserMessage(status: number): string {
  if (status >= 500) return "Incident temporaire du service Pennylane.";
  return HTTP_USER_MESSAGES[status] ?? "Erreur API Pennylane.";
}

export class PennylaneError extends Error {}
export class PennylaneConfigurationError extends PennylaneError {}
export class PennylanePermissionError extends PennylaneError {}
export class PennylaneApiError extends PennylaneError {
  constructor(
    message: string,
    readonly details: {
      status?: number;
      endpoint?: string;
      responseBody?: string;
      requestId?: string;
    } = {},
  ) {
    super(message);
  }
  get userMessage(): string {
    return this.details.status === undefined
      ? "Erreur réseau Pennylane."
      : httpUserMessage(this.details.status);
  }
}

export function validatePennylaneConfig(config: PennylaneConfig, forWrite = false) {
  if (!config.apiToken) throw new PennylaneConfigurationError("PENNYLANE_API_TOKEN est absent.");
  if (!config.companyId) throw new PennylaneConfigurationError("PENNYLANE_COMPANY_ID est absent.");
  if (!forWrite) return;
  if (config.readOnly) {
    throw new PennylanePermissionError("Le connecteur est en lecture seule (PENNYLANE_READ_ONLY=true).");
  }
  if (config.dryRun) {
    throw new PennylanePermissionError("Le connecteur est en simulation (PENNYLANE_DRY_RUN=true).");
  }
  if (config.environment === "production" && !config.allowProductionWrites) {
    throw new PennylanePermissionError(
      "Publication en production non activée : PENNYLANE_ALLOW_PRODUCTION_WRITES=true requis.",
    );
  }
}

/** État affichable dans l'interface (sans secret). */
export function pennylaneStatus() {
  const config = pennylaneConfig();
  return {
    configured: Boolean(config.apiToken && config.companyId),
    environment: config.environment,
    readOnly: config.readOnly,
    dryRun: config.dryRun,
    writesEnabled:
      !config.readOnly &&
      !config.dryRun &&
      (config.environment !== "production" || config.allowProductionWrites),
  };
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Params = Record<string, string | number | boolean | undefined | null>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type PennylaneClientOptions = {
  config?: PennylaneConfig;
  timeoutMs?: number;
  maxRetries?: number;
  backoffMs?: number;
  /** Injection pour les tests. */
  fetch?: typeof fetch;
};

export class PennylaneClient {
  readonly config: PennylaneConfig;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly backoffMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: PennylaneClientOptions = {}) {
    this.config = options.config ?? pennylaneConfig();
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.backoffMs = options.backoffMs ?? 200;
    this.fetchImpl = options.fetch ?? fetch;
  }

  private url(path: string, params?: Params): string {
    if (!path.startsWith("/")) throw new Error("Le chemin Pennylane doit commencer par '/'.");
    const url = new URL(`${this.config.baseUrl}${path}`);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  async request<T = unknown>(
    method: Method,
    path: string,
    options: { params?: Params; json?: unknown; forWrite?: boolean } = {},
  ): Promise<T> {
    validatePennylaneConfig(this.config, options.forWrite || method !== "GET");
    const requestId = crypto.randomUUID().replaceAll("-", "");
    const headers = {
      Authorization: `Bearer ${this.config.apiToken}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Correlation-ID": requestId,
    };
    const attempts = method === "GET" ? this.maxRetries + 1 : 1;
    let response: Response | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        response = await this.fetchImpl(this.url(path, options.params), {
          method,
          headers,
          body: options.json === undefined ? undefined : JSON.stringify(options.json),
          signal: AbortSignal.timeout(this.timeoutMs),
          cache: "no-store",
        });
      } catch (error) {
        if (attempt + 1 >= attempts) {
          throw new PennylaneApiError(
            `Erreur réseau Pennylane sur ${method} ${path} : ${(error as Error).message}`,
            { endpoint: path, requestId },
          );
        }
        await sleep(this.backoffMs * 2 ** attempt);
        continue;
      }
      if (!RETRY_STATUS.has(response.status) || attempt + 1 >= attempts) break;
      const retryAfter = Number(response.headers.get("Retry-After"));
      const delay =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter, 10) * 1000
          : this.backoffMs * 2 ** attempt;
      await sleep(delay);
    }
    if (!response) throw new PennylaneApiError("Aucune réponse Pennylane.", { endpoint: path });
    const text = await response.text();
    if (!response.ok) {
      throw new PennylaneApiError(
        `${httpUserMessage(response.status)} (HTTP ${response.status} sur ${method} ${path}).`,
        { status: response.status, endpoint: path, responseBody: text.slice(0, 2000), requestId },
      );
    }
    if (!text) return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new PennylaneApiError(`Réponse JSON invalide de Pennylane sur ${method} ${path}.`, {
        status: response.status,
        endpoint: path,
        responseBody: text.slice(0, 2000),
        requestId,
      });
    }
  }

  get<T = unknown>(path: string, params?: Params) {
    return this.request<T>("GET", path, { params });
  }
  post<T = unknown>(path: string, json?: unknown) {
    return this.request<T>("POST", path, { json, forWrite: true });
  }
  put<T = unknown>(path: string, json?: unknown) {
    return this.request<T>("PUT", path, { json, forWrite: true });
  }
  patch<T = unknown>(path: string, json?: unknown) {
    return this.request<T>("PATCH", path, { json, forWrite: true });
  }

  /**
   * Parcourt une liste paginée par curseur (`limit=100`). S'arrête après
   * `maxPages` pour borner la durée d'une fonction Vercel ; `nextCursor`
   * permet au client de reprendre au lot suivant.
   */
  async list<T = Record<string, unknown>>(
    path: string,
    params: Params = {},
    options: { maxPages?: number; cursor?: string | null } = {},
  ): Promise<{ items: T[]; nextCursor: string | null }> {
    const items: T[] = [];
    const seen = new Set<string>();
    let cursor = options.cursor ?? null;
    const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY;
    for (let page = 0; page < maxPages; page++) {
      const payload = await this.get<{
        items?: T[];
        results?: T[];
        has_more?: boolean;
        next_cursor?: string | null;
        next?: { cursor?: string | null } | string | null;
      }>(path, { limit: 100, ...params, cursor: cursor ?? undefined });
      const pageItems = payload?.items ?? payload?.results ?? [];
      items.push(...pageItems);
      const next =
        payload?.next_cursor ??
        (typeof payload?.next === "object" ? payload?.next?.cursor : payload?.next) ??
        null;
      const done = payload?.has_more === false || !next || pageItems.length === 0 || seen.has(next);
      if (done) return { items, nextCursor: null };
      seen.add(next);
      cursor = next;
    }
    return { items, nextCursor: cursor };
  }

  /** Vérifie que le jeton appartient bien à la société configurée (`/me`). */
  async getCurrentCompany(): Promise<{ id: string; name: string }> {
    const payload = await this.get<Record<string, unknown>>("/me");
    const data = payload?.data as Record<string, unknown> | undefined;
    const company = (payload?.company ?? data?.company) as Record<string, unknown> | undefined;
    if (!company) {
      throw new PennylaneApiError("Réponse /me Pennylane invalide : société absente.", { endpoint: "/me" });
    }
    const id = String(company.id ?? company.uuid ?? "").trim();
    const name = String(company.name ?? company.company_name ?? "").trim();
    if (!id) {
      throw new PennylaneApiError("Réponse /me Pennylane invalide : identifiant société absent.", {
        endpoint: "/me",
      });
    }
    const expected = (this.config.companyId ?? "").trim();
    if (expected && id !== expected) {
      throw new PennylanePermissionError(
        `La société Pennylane authentifiée ne correspond pas à PENNYLANE_COMPANY_ID (${expected}). Société reçue : ${id}.`,
      );
    }
    return { id, name };
  }
}
