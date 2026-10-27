import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { predictionUpload, predictionUploadChunk } from "@/lib/db/schema";
import type { PredictionCreationConfig } from "./config";
import { PredictionJobError } from "./errors";
import { PredictionJobRepository } from "./job-repository";
import { type PrivatePredictionArchives, sha256 } from "./private-archives";
import { type PredictionPrincipal, validClosingDate, view } from "./service";
import { UPLOAD_CHUNK_BYTES, UploadChunkSchema, UploadStartSchema } from "./upload-contracts";

const denied = (code: string, status = 409): never => {
  throw new PredictionJobError(code, code, status);
};
async function owned(db: Db, scope: string, actor: PredictionPrincipal, id: string) {
  const [u] = await db
    .select()
    .from(predictionUpload)
    .where(
      and(
        eq(predictionUpload.id, id),
        eq(predictionUpload.scopeId, scope),
        eq(predictionUpload.actor, actor.email),
      ),
    )
    .for("update");
  if (!u) return denied("UPLOAD_NOT_FOUND", 404);
  return u;
}
export async function startUpload(
  db: Db,
  config: PredictionCreationConfig,
  actor: PredictionPrincipal,
  raw: unknown,
) {
  const input = UploadStartSchema.parse(raw),
    closingDate = validClosingDate(input.closingDate);
  const id = randomUUID();
  const [u] = await db
    .insert(predictionUpload)
    .values({
      id,
      scopeId: config.scopeId,
      actor: actor.email,
      filename: input.filename,
      size: input.size,
      closingDate,
      chunkCount: Math.ceil(input.size / UPLOAD_CHUNK_BYTES),
      expiresAt: new Date(Date.now() + 86400000),
    })
    .returning();
  return { uploadId: u.id, chunkBytes: UPLOAD_CHUNK_BYTES, chunkCount: u.chunkCount };
}
export async function putUploadChunk(
  db: Db,
  scope: string,
  actor: PredictionPrincipal,
  id: string,
  raw: unknown,
  archives: PrivatePredictionArchives,
) {
  const input = UploadChunkSchema.parse(raw),
    bytes = Buffer.from(input.base64, "base64");
  if (bytes.toString("base64") !== input.base64) denied("UPLOAD_BASE64_INVALID", 400);
  return db.transaction(async (tx) => {
    const u = await owned(tx as Db, scope, actor, id);
    if (u.state !== "OPEN" || u.expiresAt <= new Date()) denied("UPLOAD_CLOSED");
    const expected = Math.min(UPLOAD_CHUNK_BYTES, u.size - input.seq * UPLOAD_CHUNK_BYTES);
    if (input.seq >= u.chunkCount || bytes.length !== expected) denied("UPLOAD_CHUNK_SIZE", 400);
    const hash = sha256(bytes);
    const [previous] = await tx
      .select()
      .from(predictionUploadChunk)
      .where(and(eq(predictionUploadChunk.uploadId, id), eq(predictionUploadChunk.seq, input.seq)));
    if (previous) {
      if (previous.sha256 !== hash) denied("UPLOAD_CHUNK_CONFLICT");
      return { status: "REUSED" };
    }
    const sealed = archives.seal(
      { scopeId: scope, runId: id, kind: `upload:${input.seq}` },
      { base64: input.base64 },
    );
    await tx
      .insert(predictionUploadChunk)
      .values({ uploadId: id, seq: input.seq, sha256: hash, size: bytes.length, sealed });
    return { status: "OK" };
  });
}
export async function completeUpload(
  db: Db,
  config: PredictionCreationConfig,
  actor: PredictionPrincipal,
  id: string,
) {
  return db.transaction(async (tx) => {
    const u = await owned(tx as Db, config.scopeId, actor, id);
    if (u.state === "OPEN" && u.expiresAt <= new Date()) denied("UPLOAD_EXPIRED");
    const [count] = await tx
      .select({ n: sql<number>`count(*)::int`, size: sql<number>`coalesce(sum(size),0)::int` })
      .from(predictionUploadChunk)
      .where(eq(predictionUploadChunk.uploadId, id));
    if (count.n !== u.chunkCount || count.size !== u.size) denied("UPLOAD_INCOMPLETE");
    const result = await new PredictionJobRepository(tx as Db, config.scopeId).create({
      id: u.jobId ?? id,
      actor: actor.email,
      closingDate: u.closingDate,
      contractVersion: config.contractVersion,
      modelVersion: config.modelVersion,
      rulesVersion: config.rulesVersion,
      featureVersion: config.featureVersion,
      identityVersion: config.identityVersion,
      idempotencyKey: `upload:${id}`,
      maxAttempts: config.maxAttempts,
    });
    await tx
      .update(predictionUpload)
      .set({ state: "QUEUED", jobId: result.job.id })
      .where(eq(predictionUpload.id, id));
    return { status: result.reused ? "REUSED" : "QUEUED", ...view(result.job) };
  });
}
/** Only the worker reads/decrypts raw bytes, one chunk at a time. No client URL is fetched. */
export async function uploadedInput(
  db: Db,
  scope: string,
  jobId: string,
  archives: PrivatePredictionArchives,
) {
  const [u] = await db
    .select()
    .from(predictionUpload)
    .where(
      and(
        eq(predictionUpload.scopeId, scope),
        eq(predictionUpload.jobId, jobId),
        eq(predictionUpload.state, "QUEUED"),
      ),
    );
  if (!u) return null;
  async function* bytes() {
    let total = 0;
    for (let seq = 0; seq < u.chunkCount; seq++) {
      const [c] = await db
        .select()
        .from(predictionUploadChunk)
        .where(and(eq(predictionUploadChunk.uploadId, u.id), eq(predictionUploadChunk.seq, seq)))
        .orderBy(asc(predictionUploadChunk.seq));
      if (!c) denied("UPLOAD_INCOMPLETE");
      const sealed = c.sealed as ReturnType<PrivatePredictionArchives["seal"]>;
      const raw = archives.open(
        { scopeId: scope, runId: u.id, kind: `upload:${seq}` },
        sealed.envelope,
        sealed.chunks,
      ) as { base64: string };
      const chunk = Buffer.from(raw.base64, "base64");
      if (chunk.length !== c.size || sha256(chunk) !== c.sha256) denied("UPLOAD_INTEGRITY");
      total += chunk.length;
      yield chunk;
    }
    if (total !== u.size) denied("UPLOAD_INTEGRITY");
  }
  return { filename: u.filename, size: u.size, bytes: bytes() };
}
