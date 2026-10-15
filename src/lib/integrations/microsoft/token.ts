import "server-only";
import type { MicrosoftConfig } from "@/lib/server/env";

export const GRAPH_RESOURCE = "https://graph.microsoft.com";
export const POWERBI_RESOURCE = "https://analysis.windows.net/powerbi/api";

type CachedToken = { value: string; expiresAt: number };
const cache = new Map<string, CachedToken>();

/**
 * Jeton applicatif (client credentials) pour une ressource Microsoft.
 * Mis en cache en mémoire jusqu'à 5 minutes avant expiration. Le secret et le
 * jeton ne sont jamais inclus dans les messages d'erreur.
 */
export async function getAppToken(config: MicrosoftConfig, resource: string): Promise<string> {
  const key = `${config.tenantId}|${config.clientId}|${resource}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now() + 5 * 60_000) return hit.value;

  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "client_credentials",
    scope: `${resource}/.default`,
  });
  let response: Response;
  try {
    response = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`,
      { method: "POST", body, signal: AbortSignal.timeout(30_000), cache: "no-store" },
    );
  } catch {
    throw new Error("Authentification Microsoft indisponible (réseau).");
  }
  if (!response.ok) {
    throw new Error(
      `Authentification Microsoft refusée (HTTP ${response.status}) : vérifier l'application Entra et son secret.`,
    );
  }
  const payload = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!payload.access_token) throw new Error("Réponse d'authentification Microsoft invalide.");
  cache.set(key, {
    value: payload.access_token,
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
  });
  return payload.access_token;
}

/** Appel HTTP authentifié avec message d'erreur sans détail sensible. */
export async function microsoftFetch(
  config: MicrosoftConfig,
  resource: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const token = await getAppToken(config, resource);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  try {
    return await fetch(url, {
      ...init,
      headers,
      cache: "no-store",
      signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 60_000),
    });
  } catch {
    throw new Error("Communication Microsoft interrompue ; vérifier l'état avant de relancer.");
  }
}
