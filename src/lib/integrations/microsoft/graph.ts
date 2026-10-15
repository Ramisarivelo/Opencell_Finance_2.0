import "server-only";
import type { MicrosoftConfig } from "@/lib/server/env";
import { getAppToken } from "./token";

/** API Microsoft Graph v1.0 (SharePoint, OneDrive). */
export const GRAPH_API = "https://graph.microsoft.com/v1.0";

export class MicrosoftNetworkError extends Error {
  constructor() {
    super("Communication Microsoft interrompue ; vérifier l’état avant de relancer.");
  }
}

export type MicrosoftRequestInit = RequestInit & {
  /** Ressource du jeton applicatif ; `null` pour une URL préauthentifiée (aucun jeton envoyé). */
  resource: string | null;
  timeoutMs?: number;
};

/**
 * Transport HTTP Microsoft injectable (les tests le remplacent). Le jeton est
 * obtenu hors du `try` : un refus d'authentification garde son propre message.
 */
export type MicrosoftTransport = (url: string, init: MicrosoftRequestInit) => Promise<Response>;

export function appTransport(config: MicrosoftConfig): MicrosoftTransport {
  return async (url, { resource, timeoutMs, ...init }) => {
    const headers = new Headers(init.headers);
    if (resource) headers.set("Authorization", `Bearer ${await getAppToken(config, resource)}`);
    try {
      return await fetch(url, {
        ...init,
        headers,
        cache: "no-store",
        signal: init.signal ?? AbortSignal.timeout(timeoutMs ?? 60_000),
      });
    } catch {
      throw new MicrosoftNetworkError();
    }
  };
}

/** Encode chaque segment d'un chemin (équivalent de `quote(path, safe='/')`). */
export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** Décode une URL sans lever sur une séquence invalide. */
export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
