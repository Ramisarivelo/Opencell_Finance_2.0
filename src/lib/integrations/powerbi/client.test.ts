import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const microsoftFetch = vi.hoisted(() => vi.fn());
vi.mock("../microsoft/token", () => ({ microsoftFetch, POWERBI_RESOURCE: "powerbi" }));

import type { PowerBiConfig } from "@/lib/server/env";
import {
  daxErrorDetail,
  executeDax,
  MAX_THROTTLE_RETRIES,
  PowerBiAccessError,
  PowerBiResultTooLargeError,
  parseExecuteQueries,
  throttleDelayMs,
} from "./client";

describe("réponses Execute Queries", () => {
  it("donne le détail d'une erreur Power BI, même si `details` n'est pas une liste", () => {
    expect(
      daxErrorDetail({
        "pbi.error": { code: "Q1", details: [{ detail: { value: "Colonne inconnue" } }] },
      }),
    ).toBe("Q1 : Colonne inconnue");
    expect(daxErrorDetail({ "pbi.error": { code: "X", details: {} } })).toBe("X");
  });

  it("signale un résultat en erreur comme à redécouper", () => {
    expect(() => parseExecuteQueries({ results: [{ error: { code: "Truncated" } }] })).toThrow(
      PowerBiResultTooLargeError,
    );
  });

  it("garde le message de la requête en erreur", () => {
    expect(() => parseExecuteQueries({ error: { "pbi.error": { code: "X", details: "texte" } } })).toThrow(
      "Power BI a retourné une erreur de requête. (X)",
    );
  });
});

describe("limite de débit Execute Queries", () => {
  const config = { workspaceId: "ws" } as PowerBiConfig;
  const ok = () =>
    new Response(JSON.stringify({ results: [{ tables: [{ rows: [{ "T[a]": 1 }] }] }] }), { status: 200 });
  const throttled = (retryAfter?: string) =>
    new Response("", { status: 429, headers: retryAfter ? { "Retry-After": retryAfter } : {} });

  afterEach(() => {
    vi.useRealTimers();
    microsoftFetch.mockReset();
  });

  it("calcule la pause : Retry-After sinon progression, plafonnée à 60 s", () => {
    expect(throttleDelayMs(0, "7", 0)).toBe(7000);
    expect(throttleDelayMs(0, null, 0)).toBe(5000);
    expect(throttleDelayMs(2, "", 0)).toBe(20_000);
    expect(throttleDelayMs(5, null, 0)).toBe(60_000);
    expect(throttleDelayMs(0, "abc", 0.5)).toBe(5500);
  });

  it("rejoue la requête après un 429 puis renvoie les lignes", async () => {
    vi.useFakeTimers();
    microsoftFetch.mockResolvedValueOnce(throttled("2")).mockResolvedValueOnce(ok());
    const pending = executeDax(config, "EVALUATE T", "ds");
    await vi.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toEqual([{ a: 1 }]);
    expect(microsoftFetch).toHaveBeenCalledTimes(2);
  });

  it("abandonne après les reprises, sans redécoupage", async () => {
    vi.useFakeTimers();
    microsoftFetch.mockImplementation(async () => throttled("1"));
    const pending = executeDax(config, "EVALUATE T", "ds");
    const outcome = expect(pending).rejects.toBeInstanceOf(PowerBiAccessError);
    await vi.advanceTimersByTimeAsync(10_000);
    await outcome;
    expect(microsoftFetch).toHaveBeenCalledTimes(MAX_THROTTLE_RETRIES + 1);
  });
});
