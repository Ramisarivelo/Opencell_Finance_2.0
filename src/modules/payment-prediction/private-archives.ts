import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { z } from "zod";
export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
/** Canonical JSON: no silent deletion of undefined/non-JSON values. Arrays preserve order. */
export function canonicalJson(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (item === null || typeof item === "string" || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(normalize);
    if (typeof item === "object" && Object.getPrototypeOf(item) === Object.prototype)
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, normalize((item as Record<string, unknown>)[key])]),
      );
    throw new Error("ARCHIVE_NON_JSON_VALUE");
  };
  return JSON.stringify(normalize(value));
}
const EnvelopeSchema = z.strictObject({
  version: z.literal("aes256gcm-gzip-v1"),
  keyId: z.string().min(1),
  iv: z.string(),
  tag: z.string(),
  plainSha256: z.string().regex(/^[a-f0-9]{64}$/),
  cipherSha256: z.string().regex(/^[a-f0-9]{64}$/),
  plainBytes: z.number().int().positive(),
  chunks: z.number().int().positive(),
});
export type Envelope = z.infer<typeof EnvelopeSchema>;
export type ArchiveBinding = { scopeId: string; runId: string; kind: string };
const MAX_BYTES = 256 * 1024 * 1024;
const CHUNK_BYTES = 192 * 1024;
const aad = (binding: ArchiveBinding, hash: string) =>
  Buffer.from(canonicalJson({ ...binding, plainSha256: hash, version: "aes256gcm-gzip-v1" }));
export class PrivatePredictionArchives {
  private readonly keys = new Map<string, Buffer>();
  constructor(
    private readonly activeKeyId: string,
    keyRing: Readonly<Record<string, string>>,
  ) {
    for (const [id, base64] of Object.entries(keyRing)) {
      const key = Buffer.from(base64, "base64");
      if (!id || key.length !== 32 || key.toString("base64") !== base64)
        throw new Error("ARCHIVE_KEY_INVALID");
      this.keys.set(id, key);
    }
    if (!this.keys.has(activeKeyId)) throw new Error("ARCHIVE_KEY_NOT_CONFIGURED");
  }
  seal(binding: ArchiveBinding, value: unknown): { envelope: Envelope; chunks: string[] } {
    const plain = Buffer.from(canonicalJson(value));
    if (plain.length > MAX_BYTES) throw new Error("ARCHIVE_SIZE_LIMIT");
    const key = this.keys.get(this.activeKeyId);
    if (!key) throw new Error("ARCHIVE_KEY_NOT_CONFIGURED");
    const iv = randomBytes(12),
      hash = sha256(plain),
      cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad(binding, hash));
    const encrypted = Buffer.concat([cipher.update(gzipSync(plain)), cipher.final()]);
    const chunks: string[] = [];
    for (let i = 0; i < encrypted.length; i += CHUNK_BYTES)
      chunks.push(encrypted.subarray(i, i + CHUNK_BYTES).toString("base64"));
    return {
      envelope: {
        version: "aes256gcm-gzip-v1",
        keyId: this.activeKeyId,
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        plainSha256: hash,
        cipherSha256: sha256(encrypted),
        plainBytes: plain.length,
        chunks: chunks.length,
      },
      chunks,
    };
  }
  open(binding: ArchiveBinding, input: unknown, chunks: string[]): unknown {
    const e = EnvelopeSchema.parse(input),
      key = this.keys.get(e.keyId);
    if (!key) throw new Error("ARCHIVE_KEY_UNAVAILABLE");
    if (chunks.length !== e.chunks || e.plainBytes > MAX_BYTES) throw new Error("ARCHIVE_CHUNKS_INVALID");
    const encrypted = Buffer.concat(chunks.map((c) => Buffer.from(c, "base64")));
    if (sha256(encrypted) !== e.cipherSha256) throw new Error("ARCHIVE_CIPHER_INTEGRITY");
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(e.iv, "base64"));
      decipher.setAAD(aad(binding, e.plainSha256));
      decipher.setAuthTag(Buffer.from(e.tag, "base64"));
      const plain = gunzipSync(Buffer.concat([decipher.update(encrypted), decipher.final()]), {
        maxOutputLength: MAX_BYTES,
      });
      const actual = Buffer.from(sha256(plain), "hex"),
        expected = Buffer.from(e.plainSha256, "hex");
      if (plain.length !== e.plainBytes || !timingSafeEqual(actual, expected)) throw new Error("integrity");
      return JSON.parse(plain.toString("utf8"));
    } catch {
      throw new Error("ARCHIVE_AUTHENTICATION_FAILED");
    }
  }
}

/** Explicit server configuration; no key is generated or persisted automatically. */
export function predictionArchivesFromEnvironment(): PrivatePredictionArchives {
  try {
    const active = z.string().min(1).parse(process.env.PAYMENT_PREDICTION_ARCHIVE_ACTIVE_KEY_ID);
    const keys = z
      .record(z.string(), z.string())
      .parse(JSON.parse(process.env.PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON ?? ""));
    return new PrivatePredictionArchives(active, keys);
  } catch {
    throw new Error("ARCHIVE_KEY_NOT_CONFIGURED");
  }
}
