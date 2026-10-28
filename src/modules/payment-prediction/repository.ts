import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { hasRole, type Role } from "@/lib/core/roles";
import type { Db } from "@/lib/db";
import {
  auditLog,
  predictionArchive,
  predictionArchiveChunk,
  predictionEvent,
  predictionEventScenario,
  predictionRun,
  predictionSnapshot,
} from "@/lib/db/schema";
import { PredictionRequestSchema } from "./contracts";
import { canonicalJson, type PrivatePredictionArchives, sha256 } from "./private-archives";
import type { ExtractedSources } from "./source-extraction";
import { type ClientDirectory, type MappingContext, mapPredictionSources } from "./source-mapper";
export type PersistencePrincipal = { email: string; role: Role | null };
/** Supplied by server wiring (getCurrentUser), never by a request body. */
export type SessionReader = () => Promise<PersistencePrincipal | null>;
const ProvenanceSchema = z.strictObject({
  datasetId: z.uuid(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  refreshStamp: z.string(),
  consistency: z.literal("COUNTS_AND_REFRESH_HISTORY_ONLY"),
});
export type PreparationInput = {
  sources: ExtractedSources;
  context: MappingContext;
  clients: ClientDirectory;
  provenance: z.infer<typeof ProvenanceSchema>;
};
const KINDS = [
  "history_raw",
  "forecast_raw",
  "request",
  "quality_report",
  "preparation_configuration",
] as const;
export type PredictionArchiveKind = (typeof KINDS)[number];

async function archiveValue(
  db: Db,
  archives: PrivatePredictionArchives,
  scopeId: string,
  runId: string,
  kind: string,
) {
  if (!(KINDS as readonly string[]).includes(kind)) throw new Error("ARCHIVE_KIND_INVALID");
  const [archive] = await db
    .select()
    .from(predictionArchive)
    .where(and(eq(predictionArchive.runId, runId), eq(predictionArchive.kind, kind)));
  if (!archive) throw new Error("ARCHIVE_NOT_FOUND");
  const chunks = await db
    .select()
    .from(predictionArchiveChunk)
    .where(eq(predictionArchiveChunk.archiveId, archive.id))
    .orderBy(asc(predictionArchiveChunk.seq));
  if (chunks.some((c, index) => c.seq !== index)) throw new Error("ARCHIVE_CHUNKS_INVALID");
  return archives.open(
    { scopeId, runId, kind },
    archive.envelope,
    chunks.map((c) => c.ciphertext),
  );
}

/**
 * INT05 worker boundary: read the exact frozen INT01 request without inventing a
 * browser session. The job repository owns worker authentication and audit.
 */
export async function loadArchivedRequest(
  db: Db,
  archives: PrivatePredictionArchives,
  scopeId: string,
  runId: string,
) {
  z.uuid().parse(runId);
  const [run] = await db
    .select({ id: predictionRun.id })
    .from(predictionRun)
    .where(and(eq(predictionRun.id, runId), eq(predictionRun.scopeId, scopeId)));
  if (!run) throw new Error("PREDICTION_RUN_NOT_FOUND");
  return PredictionRequestSchema.parse(await archiveValue(db, archives, scopeId, runId, "request"));
}

/** No route, model, worker, state transition, publication or deletion is exposed. */
export class PredictionRepository {
  constructor(
    private readonly db: Db,
    private readonly scopeId: string,
    private readonly session: SessionReader,
    private readonly archives: PrivatePredictionArchives,
  ) {
    z.string().trim().min(1).max(256).parse(scopeId);
  }
  private async actor(write = false) {
    const actor = await this.session();
    if (
      !actor ||
      !hasRole(actor.role, write ? "editor" : "viewer") ||
      !z.email().safeParse(actor.email).success
    )
      throw new Error("PREDICTION_ACCESS_DENIED");
    return actor;
  }
  private async scopedRun(id: string) {
    z.uuid().parse(id);
    const [run] = await this.db
      .select()
      .from(predictionRun)
      .where(and(eq(predictionRun.id, id), eq(predictionRun.scopeId, this.scopeId)));
    if (!run) throw new Error("PREDICTION_RUN_NOT_FOUND");
    return run;
  }
  async prepare(inputValue: PreparationInput) {
    const actor = await this.actor(true);
    const input = structuredClone(inputValue);
    const provenance = ProvenanceSchema.parse(input.provenance);
    if (
      Date.parse(provenance.finishedAt) < Date.parse(provenance.startedAt) ||
      Date.parse(input.context.extractedAt) !== Date.parse(provenance.finishedAt)
    )
      throw new Error("PREPARATION_PROVENANCE_INVALID");
    const prepared = mapPredictionSources(input.sources, input.context, input.clients);
    const request = prepared.request;
    const preparedHash = sha256(
      canonicalJson({
        ...request,
        runId: null,
        snapshots: { history: input.sources.history.sha256, forecast: input.sources.forecast.sha256 },
      }),
    );
    const clientDirectoryHash = sha256(canonicalJson(input.clients));
    const key = sha256(
      canonicalJson({
        scopeId: this.scopeId,
        datasetId: provenance.datasetId,
        preparedHash,
        clientDirectoryHash,
        identityVersion: "evt-v1",
      }),
    );
    const runId = request.runId;
    const payloads: Record<PredictionArchiveKind, unknown> = {
      history_raw: input.sources.history.rows,
      forecast_raw: input.sources.forecast.rows,
      request,
      quality_report: {
        controls: prepared.controls,
        summaries: prepared.summaries,
        reviews: prepared.reviews,
        excluded: prepared.excluded,
      },
      preparation_configuration: {
        clients: input.clients,
        provenance,
        identityVersion: "evt-v1",
        limits: input.sources.limits,
        queries: input.sources.queries,
      },
    };
    // Encryption/validation errors happen before opening a DB transaction.
    const sealed = KINDS.map((kind) => ({
      id: randomUUID(),
      kind,
      ...this.archives.seal({ scopeId: this.scopeId, runId, kind }, payloads[kind]),
    }));
    return this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(predictionRun)
        .values({
          id: runId,
          scopeId: this.scopeId,
          createdBy: actor.email,
          closingDate: request.closingDate,
          contractVersion: request.contractVersion,
          modelVersion: request.modelVersion,
          rulesVersion: request.rulesVersion,
          featureVersion: request.featureVersion,
          identityVersion: "evt-v1",
          idempotencyKey: key,
          preparedHash,
        })
        .onConflictDoNothing()
        .returning();
      if (!inserted) {
        const [existing] = await tx
          .select()
          .from(predictionRun)
          .where(and(eq(predictionRun.scopeId, this.scopeId), eq(predictionRun.idempotencyKey, key)));
        if (!existing) throw new Error("PREDICTION_RUN_ID_CONFLICT");
        await tx.insert(auditLog).values({
          actor: actor.email,
          module: "payment-prediction",
          action: "prepare.reused",
          entity: "prediction_run",
          entityId: existing.id,
          after: { scopeId: this.scopeId },
        });
        return {
          runId: existing.id,
          reused: true,
          state: existing.state,
          publicationAuthorized: false as const,
        };
      }
      for (const archive of sealed) {
        await tx
          .insert(predictionArchive)
          .values({ id: archive.id, runId, kind: archive.kind, envelope: archive.envelope });
        const values = archive.chunks.map((ciphertext, seq) => ({ archiveId: archive.id, seq, ciphertext }));
        for (let offset = 0; offset < values.length; offset += 100)
          await tx.insert(predictionArchiveChunk).values(values.slice(offset, offset + 100));
        if (archive.kind === "history_raw" || archive.kind === "forecast_raw") {
          const stream = archive.kind === "history_raw" ? "history" : "forecast";
          await tx.insert(predictionSnapshot).values({
            id: randomUUID(),
            runId,
            kind: stream,
            archiveId: archive.id,
            datasetId: provenance.datasetId,
            sourceSha256: input.sources[stream].sha256,
            rowCount: input.sources[stream].receivedRows,
            extractedAt: new Date(provenance.finishedAt),
            provenance,
          });
        }
      }
      const events = [
        ...new Map(
          request.forecastEvents.map((f) => [
            f.eventId,
            {
              runId,
              eventId: f.eventId,
              clientId: f.clientId,
              invoiceDate: f.invoiceDate,
              attributes: {
                billableCustomer: f.billableCustomer,
                shortCode: f.shortCode,
                longCode: f.longCode,
                project: f.project,
                revenueCategory: f.revenueCategory,
                revenueSubCategory: f.revenueSubCategory,
                periodStartDate: f.periodStartDate,
                periodEndDate: f.periodEndDate,
                dueDate: f.dueDate,
                paymentTerms: f.paymentTerms,
              },
            },
          ]),
        ).values(),
      ];
      for (let offset = 0; offset < events.length; offset += 500)
        await tx.insert(predictionEvent).values(events.slice(offset, offset + 500));
      const scenarios = request.forecastEvents.map((f) => ({
        runId,
        eventId: f.eventId,
        scenario: f.scenario,
        invoiceId: f.invoiceId,
        invoiceLineId: f.invoiceLineId,
        sourceKey: f.sourceKey,
        currency: f.currency,
        baseAmountExVat: f.baseAmountExVat,
        sourceExpectedPaymentDate: f.sourceExpectedPaymentDate,
      }));
      for (let offset = 0; offset < scenarios.length; offset += 500)
        await tx.insert(predictionEventScenario).values(scenarios.slice(offset, offset + 500));
      await tx.insert(auditLog).values({
        actor: actor.email,
        module: "payment-prediction",
        action: "prepare.created",
        entity: "prediction_run",
        entityId: runId,
        after: {
          scopeId: this.scopeId,
          idempotencyKey: key,
          preparedHash,
          events: events.length,
          scenarios: scenarios.length,
          archives: sealed.length,
          predictionsGenerated: false,
        },
      });
      return { runId, reused: false, state: inserted.state, publicationAuthorized: false as const };
    });
  }
  async getRun(id: string) {
    await this.actor();
    return this.scopedRun(id);
  }
  async listPreparedEvents(id: string) {
    await this.actor();
    await this.scopedRun(id);
    return this.db
      .select()
      .from(predictionEventScenario)
      .where(eq(predictionEventScenario.runId, id))
      .orderBy(asc(predictionEventScenario.eventId), asc(predictionEventScenario.scenario));
  }
  async readArchive(id: string, kind: PredictionArchiveKind) {
    const actor = await this.actor();
    await this.scopedRun(id);
    const value = await archiveValue(this.db, this.archives, this.scopeId, id, kind);
    await this.db.insert(auditLog).values({
      actor: actor.email,
      module: "payment-prediction",
      action: "archive.read",
      entity: "prediction_run",
      entityId: id,
      after: { scopeId: this.scopeId, kind },
    });
    return value;
  }
  async loadRequest(id: string) {
    return PredictionRequestSchema.parse(await this.readArchive(id, "request"));
  }
}
