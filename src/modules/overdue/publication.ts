import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, lt } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { auditLog, overduePublication, overduePublicationLock } from "@/lib/db/schema";
import type { CloudOps, DriveItem } from "./cloud-client";
import { EXPECTED, validateEdits } from "./edits";
import type {
  OverdueLine,
  PublicationCounts,
  PublicationPreviewRow,
  PublicationStatus,
  PublishedRow,
} from "./types";
import { canonical, prepareWorkbook } from "./workbook-merge";

/**
 * Publication SharePoint puis actualisation Power BI (port de `prepare`,
 * `publish` et `check_publication` de `overdue_cloud.py`).
 *
 * Adaptations serverless :
 * - l'état `last_publication.json` devient la ligne `overdue_publication` du périmètre ;
 * - le fichier `.lock` devient une ligne `overdue_publication_lock` (reprise après 10 min) ;
 * - la copie locale du classeur d'origine est remplacée par l'historique des
 *   versions SharePoint : l'eTag et la date de la version écrasée sont conservés ;
 * - le classeur n'est pas gardé en mémoire entre l'aperçu et la publication :
 *   la publication relit le fichier et vérifie qu'eTag et empreinte de grille
 *   sont ceux de l'aperçu confirmé (puis l'envoi est conditionné par If-Match).
 */

/** Durée après laquelle un verrou est réputé abandonné (au-delà de maxDuration). */
const LOCK_TTL_MS = 10 * 60_000;
const TERMINAL = new Set(["Completed", "Failed", "Disabled", "Cancelled"]);

export type PublicationPlan = {
  url: string;
  driveId: string;
  itemId: string;
  etag: string;
  lastModified: string | null;
  content: Uint8Array;
  counts: PublicationCounts;
  preview: PublicationPreviewRow[];
  rows: PublishedRow[];
  fingerprint: string;
  company: string;
};

export type PublicationState = {
  scope: string;
  status: PublicationStatus;
  sourceUrl: string;
  counts: PublicationCounts;
  rows: PublishedRow[];
  requestId: string | null;
  previousEtag: string | null;
  previousModifiedAt: string | null;
  newEtag: string | null;
  actor: string;
  updatedAt: string;
};

/** Empreinte stable de la grille publiée. */
export function fingerprint(frame: OverdueLine[]): string {
  return createHash("sha256").update(JSON.stringify(frame)).digest("hex");
}

export function publicationScope(config: {
  workspaceId: string;
  datasetId: string;
  companyId: string;
}): string {
  const identity = `${config.workspaceId}|${config.datasetId}|${config.companyId}`;
  return createHash("sha256").update(identity).digest("hex").slice(0, 20);
}

/** Compare la grille avec le classeur SharePoint (aucune écriture). */
export async function preparePublication(
  client: CloudOps,
  original: OverdueLine[],
  edited: OverdueLine[],
  company: string,
): Promise<PublicationPlan> {
  const frame = validateEdits(original, edited);
  if (frame.length === 0) throw new Error("Aucune ligne à publier.");
  if (String(company) !== String(client.config.companyId)) {
    throw new Error("Société extraite différente de la société configurée.");
  }
  const { url, driveId, item } = await client.source();
  const content = await client.download(driveId, item);
  const latest = await client.item(driveId, item.id);
  if (latest.eTag !== item.eTag) throw new Error("Source modifiée pendant sa lecture. Recommencer.");
  const plan = await prepareWorkbook(content, frame, client.config.sheet);
  const rows: PublishedRow[] = frame.map((row) => ({
    invoiceNumber: canonical("Invoice ID", row.invoiceNumber) as string,
    lineId: canonical("Invoice Line ID", row.lineId) as string,
    expectedDate: canonical(EXPECTED, row.expectedDate) as string,
  }));
  return {
    url,
    driveId,
    itemId: item.id,
    etag: item.eTag as string,
    lastModified: item.lastModifiedDateTime ?? null,
    content: plan.content,
    counts: plan.counts,
    preview: plan.preview,
    rows,
    fingerprint: fingerprint(frame),
    company: String(company),
  };
}

async function acquireLock(db: Db, scope: string, actor: string): Promise<string> {
  const token = randomUUID();
  const inserted = await db
    .insert(overduePublicationLock)
    .values({ scope, token, actor })
    .onConflictDoNothing()
    .returning({ token: overduePublicationLock.token });
  if (inserted.length === 1) return token;
  // Verrou d'une fonction interrompue (délai Vercel dépassé) : repris après expiration.
  const stale = await db
    .update(overduePublicationLock)
    .set({ token, actor, acquiredAt: new Date() })
    .where(
      and(
        eq(overduePublicationLock.scope, scope),
        lt(overduePublicationLock.acquiredAt, new Date(Date.now() - LOCK_TTL_MS)),
      ),
    )
    .returning({ token: overduePublicationLock.token });
  if (stale.length === 1) return token;
  throw new Error("Publication déjà en cours.");
}

async function releaseLock(db: Db, scope: string, token: string) {
  await db
    .delete(overduePublicationLock)
    .where(and(eq(overduePublicationLock.scope, scope), eq(overduePublicationLock.token, token)));
}

function toState(row: typeof overduePublication.$inferSelect): PublicationState {
  return {
    scope: row.scope,
    status: row.status as PublicationStatus,
    sourceUrl: row.sourceUrl,
    counts: row.counts as PublicationCounts,
    rows: row.rows as PublishedRow[],
    requestId: row.requestId,
    previousEtag: row.previousEtag,
    previousModifiedAt: row.previousModifiedAt,
    newEtag: row.newEtag,
    actor: row.actor,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function loadPublication(db: Db, scope: string): Promise<PublicationState | null> {
  const [row] = await db.select().from(overduePublication).where(eq(overduePublication.scope, scope));
  return row ? toState(row) : null;
}

/** Dernière publication de la société, sans appel Power BI (affichage de la page). */
export async function loadLatestPublication(db: Db, company: string): Promise<PublicationState | null> {
  const [row] = await db
    .select()
    .from(overduePublication)
    .where(eq(overduePublication.companyId, String(company)))
    .orderBy(desc(overduePublication.updatedAt))
    .limit(1);
  return row ? toState(row) : null;
}

type Writable = Omit<typeof overduePublication.$inferInsert, "createdAt">;

async function writeState(db: Db, values: Writable) {
  const { scope: _scope, ...rest } = values;
  await db
    .insert(overduePublication)
    .values({ ...values, updatedAt: new Date() })
    .onConflictDoUpdate({ target: overduePublication.scope, set: { ...rest, updatedAt: new Date() } });
}

/**
 * Publie le classeur préparé puis demande l'actualisation du modèle. Chaque
 * étape est enregistrée avant l'appel suivant : après une erreur, l'état
 * indique ce qui a réellement eu lieu.
 */
export async function publish(
  db: Db,
  client: CloudOps,
  plan: PublicationPlan,
  actor: string,
): Promise<PublicationState> {
  const config = client.config;
  if (plan.company !== String(config.companyId))
    throw new Error("Contexte modifié ; refaire la préparation.");
  const scope = publicationScope(config);
  const token = await acquireLock(db, scope, actor);
  try {
    const previous = await loadPublication(db, scope);
    if (previous?.status === "refresh_pending" && previous.requestId) {
      if (!TERMINAL.has(await client.refreshStatus(previous.requestId))) {
        throw new Error(
          "Une actualisation précédente est encore en cours. Vérifiez son résultat avant de publier.",
        );
      }
    }
    const state: Writable = {
      scope,
      workspaceId: config.workspaceId,
      datasetId: config.datasetId,
      companyId: String(config.companyId),
      status: "prepared",
      sourceUrl: plan.url,
      driveId: plan.driveId,
      itemId: plan.itemId,
      previousEtag: null,
      previousModifiedAt: null,
      newEtag: null,
      rows: plan.rows,
      counts: plan.counts,
      requestId: null,
      actor,
    };
    await writeState(db, state);
    if (plan.counts.added_rows || plan.counts.updated_rows) {
      // Version écrasée : restaurable depuis l'historique des versions SharePoint.
      state.previousEtag = plan.etag;
      state.previousModifiedAt = plan.lastModified;
      state.status = "upload_started";
      await writeState(db, state);
      const uploaded: DriveItem = await client.upload({
        driveId: plan.driveId,
        itemId: plan.itemId,
        etag: plan.etag,
        content: plan.content,
      });
      state.newEtag = uploaded?.eTag ?? null;
    } else {
      // Source et modèle déjà concordants : aucune actualisation.
      try {
        await client.verify(plan.rows);
        state.status = "verified";
        await writeState(db, state);
        return (await loadPublication(db, scope)) as PublicationState;
      } catch {
        // Modèle pas encore à jour : actualisation nécessaire.
      }
    }
    state.status = "source_saved";
    await writeState(db, state);
    state.requestId = await client.startRefresh();
    state.status = "refresh_pending";
    await writeState(db, state);
    await db.insert(auditLog).values({
      actor,
      module: "overdue",
      action: "publication",
      entity: "sharepoint_workbook",
      entityId: scope,
      after: { url: plan.url, counts: plan.counts, previousEtag: state.previousEtag, newEtag: state.newEtag },
    });
    return (await loadPublication(db, scope)) as PublicationState;
  } finally {
    await releaseLock(db, scope, token);
  }
}

/** Suivi de l'actualisation demandée, puis vérification DAX des dates. */
export async function checkPublication(db: Db, client: CloudOps): Promise<PublicationState> {
  const scope = publicationScope(client.config);
  const state = await loadPublication(db, scope);
  if (!state) throw new Error("Aucune publication à vérifier.");
  if (!state.requestId) return state;
  const status = await client.refreshStatus(state.requestId);
  let next: PublicationStatus;
  if (status === "Completed") {
    await client.verify(state.rows);
    next = "verified";
  } else if (status === "Failed" || status === "Disabled" || status === "Cancelled") {
    next = "refresh_failed";
  } else {
    next = "refresh_pending";
  }
  await db
    .update(overduePublication)
    .set({ status: next, updatedAt: new Date() })
    .where(eq(overduePublication.scope, scope));
  return (await loadPublication(db, scope)) as PublicationState;
}
