import type { PennylaneConfig } from "@/lib/server/env";
import type { FakePennylane } from "../../../../scripts/dev-pennylane/api";
import { PennylaneApiError, PennylaneClient } from "./client";
import type { PennylaneReader, QueryParams } from "./cutoff-types";

/** Aides de test : le faux Pennylane (scripts/dev-pennylane) derrière `fetch` ou un lecteur direct. */

export const MOCK_BASE_URL = "http://mock.local/api/external/v2";

export function testConfig(overrides: Partial<PennylaneConfig> = {}): PennylaneConfig {
  return {
    baseUrl: MOCK_BASE_URL,
    apiToken: "test-token",
    companyId: "mock-company",
    environment: "sandbox",
    readOnly: true,
    dryRun: true,
    allowProductionWrites: false,
    ...overrides,
  };
}

/** `fetch` branché sur le faux serveur (aucun réseau). */
export function fakeFetch(api: FakePennylane): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const result = api.handle(
      init?.method ?? "GET",
      url.pathname,
      Object.fromEntries(url.searchParams),
      body,
    );
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { "Content-Type": "application/json", ...(result.headers ?? {}) },
    });
  }) as typeof fetch;
}

export function fakeClient(api: FakePennylane, overrides: Partial<PennylaneConfig> = {}): PennylaneClient {
  return new PennylaneClient({
    config: testConfig(overrides),
    fetch: fakeFetch(api),
    backoffMs: 1,
  });
}

/** Lecteur direct (sans le client) qui suit le nombre d'appels simultanés. */
export function fakeReader(
  api: FakePennylane,
  options: { delayMs?: number } = {},
): PennylaneReader & { inFlight: { current: number; max: number } } {
  const inFlight = { current: 0, max: 0 };
  return {
    inFlight,
    async get<T = unknown>(path: string, params?: QueryParams): Promise<T> {
      inFlight.current += 1;
      inFlight.max = Math.max(inFlight.max, inFlight.current);
      try {
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        const query = Object.fromEntries(
          Object.entries(params ?? {})
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)]),
        );
        const result = api.handle("GET", path, query);
        if (result.status !== 200) {
          throw new PennylaneApiError(`HTTP ${result.status} sur GET ${path}`, {
            status: result.status,
            endpoint: path,
          });
        }
        return result.body as T;
      } finally {
        inFlight.current -= 1;
      }
    },
  };
}
