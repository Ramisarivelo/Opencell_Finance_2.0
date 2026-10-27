import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  canonicalJson,
  PrivatePredictionArchives,
  predictionArchivesFromEnvironment,
} from "./private-archives";

const key = Buffer.alloc(32, 7).toString("base64"); // SYNTHETIC TEST KEY ONLY.
const binding = { scopeId: "SYNTHETIC-SCOPE", runId: "SYNTHETIC-RUN", kind: "request" };
describe("INT03 private encrypted archives", () => {
  it("roundtrips without embedding client data in plaintext ciphertext", () => {
    const store = new PrivatePredictionArchives("test", { test: key });
    const value = { client: "SYNTHETIC CLIENT", datePaid: null, amount: "100.00" };
    const sealed = store.seal(binding, value);
    expect(store.open(binding, sealed.envelope, sealed.chunks)).toEqual(value);
    expect(JSON.stringify(sealed)).not.toContain("SYNTHETIC CLIENT");
  });
  it("uses a fresh nonce without changing the plaintext hash", () => {
    const store = new PrivatePredictionArchives("test", { test: key });
    const a = store.seal(binding, { a: 1 }),
      b = store.seal(binding, { a: 1 });
    expect(a.envelope.plainSha256).toBe(b.envelope.plainSha256);
    expect(a.envelope.iv).not.toBe(b.envelope.iv);
    expect(a.chunks).not.toEqual(b.chunks);
  });
  it("chunks and restores incompressible synthetic payloads", () => {
    const store = new PrivatePredictionArchives("test", { test: key });
    const value = { synthetic: randomBytes(450_000).toString("base64") };
    const sealed = store.seal(binding, value);
    expect(sealed.chunks.length).toBeGreaterThan(1);
    expect(store.open(binding, sealed.envelope, sealed.chunks)).toEqual(value);
  });
  it("rejects tampering and missing fragments", () => {
    const store = new PrivatePredictionArchives("test", { test: key });
    const sealed = store.seal(binding, { a: 1 });
    expect(() => store.open(binding, sealed.envelope, [])).toThrow("ARCHIVE_CHUNKS_INVALID");
    expect(() => store.open(binding, sealed.envelope, [Buffer.alloc(40, 9).toString("base64")])).toThrow(
      "ARCHIVE_CIPHER_INTEGRITY",
    );
  });
  it("binds authentication to scope, run and kind", () => {
    const store = new PrivatePredictionArchives("test", { test: key });
    const sealed = store.seal(binding, { a: 1 });
    for (const changed of [
      { ...binding, scopeId: "OTHER" },
      { ...binding, runId: "OTHER" },
      { ...binding, kind: "OTHER" },
    ]) {
      expect(() => store.open(changed, sealed.envelope, sealed.chunks)).toThrow(
        "ARCHIVE_AUTHENTICATION_FAILED",
      );
    }
  });
  it("supports key rotation and rejects missing or wrong keys", () => {
    const old = new PrivatePredictionArchives("old", { old: key });
    const sealed = old.seal(binding, { a: 1 });
    const next = new PrivatePredictionArchives("new", {
      old: key,
      new: Buffer.alloc(32, 8).toString("base64"),
    });
    expect(next.open(binding, sealed.envelope, sealed.chunks)).toEqual({ a: 1 });
    expect(() =>
      new PrivatePredictionArchives("new", { new: key }).open(binding, sealed.envelope, sealed.chunks),
    ).toThrow("ARCHIVE_KEY_UNAVAILABLE");
    expect(() =>
      new PrivatePredictionArchives("old", { old: Buffer.alloc(32, 1).toString("base64") }).open(
        binding,
        sealed.envelope,
        sealed.chunks,
      ),
    ).toThrow("ARCHIVE_AUTHENTICATION_FAILED");
  });
  it("does not generate default keys and rejects malformed key material", () => {
    expect(() => new PrivatePredictionArchives("test", {})).toThrow("ARCHIVE_KEY_NOT_CONFIGURED");
    expect(() => new PrivatePredictionArchives("test", { test: "invalid" })).toThrow("ARCHIVE_KEY_INVALID");
    vi.stubEnv("PAYMENT_PREDICTION_ARCHIVE_ACTIVE_KEY_ID", "");
    vi.stubEnv("PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON", "");
    try {
      expect(() => predictionArchivesFromEnvironment()).toThrow("ARCHIVE_KEY_NOT_CONFIGURED");
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("canonicalizes object keys but not array order, and never strips invalid values", () => {
    expect(canonicalJson({ b: 2, a: 1 })).toBe(canonicalJson({ a: 1, b: 2 }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
    for (const value of [
      { a: undefined },
      { a: Number.NaN },
      { a: Number.POSITIVE_INFINITY },
      { a: new Date() },
    ])
      expect(() => canonicalJson(value)).toThrow("ARCHIVE_NON_JSON_VALUE");
  });
});
