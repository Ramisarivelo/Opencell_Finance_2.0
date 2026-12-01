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
  PowerBiThrottledError,
  parseExecuteQueries,
  resolveDatasetId,
  shouldSplitAfter,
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

  it("calcule la pause : Retry-After (secondes ou date) sinon progression ; null au-delà de 60 s", () => {
    expect(throttleDelayMs(0, "7", 0)).toBe(7000);
    expect(throttleDelayMs(0, null, 0)).toBe(5000);
    expect(throttleDelayMs(2, "", 0)).toBe(20_000);
    expect(throttleDelayMs(0, "abc", 0.5)).toBe(5500);
    expect(throttleDelayMs(0, "10", 1)).toBe(12_000);
    expect(throttleDelayMs(0, "120", 0)).toBeNull();
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(throttleDelayMs(0, "Tue, 01 Dec 2026 10:00:30 GMT", 0, now)).toBe(30_000);
  });

  it("ne reprend pas au-delà du délai limite (sonde : deadline 0)", async () => {
    microsoftFetch.mockImplementation(async () => throttled("1"));
    await expect(executeDax(config, "EVALUATE T", "ds", { deadline: 0 })).rejects.toBeInstanceOf(
      PowerBiThrottledError,
    );
    expect(microsoftFetch).toHaveBeenCalledTimes(1);
  });

  it("ne reprend pas si Power BI demande plus de 60 s", async () => {
    microsoftFetch.mockImplementation(async () => throttled("120"));
    await expect(executeDax(config, "EVALUATE T", "ds")).rejects.toBeInstanceOf(PowerBiThrottledError);
    expect(microsoftFetch).toHaveBeenCalledTimes(1);
  });

  it("laisse un 503 persistant redécoupable", async () => {
    microsoftFetch.mockImplementation(async () => new Response("", { status: 503 }));
    const error = await executeDax(config, "EVALUATE T", "ds", { deadline: 0 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(shouldSplitAfter(error)).toBe(true);
  });

  it("la recherche du jeu de données remonte la limite de débit au lieu d'essayer le suivant", async () => {
    microsoftFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ value: [{ id: "a" }, { id: "b" }] })))
      .mockResolvedValue(throttled("1"));
    await expect(resolveDatasetId({ workspaceId: "ws2" } as PowerBiConfig)).rejects.toBeInstanceOf(
      PowerBiThrottledError,
    );
    expect(microsoftFetch).toHaveBeenCalledTimes(2);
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
