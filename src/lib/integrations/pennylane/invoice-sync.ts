import "server-only";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  pennylaneCustomer,
  pennylaneInvoice,
  pennylaneInvoiceCategory,
  pennylaneInvoiceLine,
  pennylaneInvoiceSync,
} from "@/lib/db/schema";
import { PennylaneApiError } from "./client";
import {
  type CategoryValues,
  type InvoiceLineValues,
  latestPaymentDate,
  type Raw,
  toCategoryValues,
  toCustomerValues,
  toInvoiceValues,
  toLineValues,
  updatedSinceFilter,
} from "./invoices";
import { fetchDeletedInvoiceIds, isFilterRejected, type PennylaneGetter, readPage } from "./overdue";

/**
 * Synchronisation incrémentale des factures clients Pennylane → Neon (`pennylane_invoice`, lignes, clients).
 *
 * Première exécution (ou `full`) : toutes les factures ; à la fin, celles qui n'ont pas été revues sont
 * retirées. Ensuite, depuis le filigrane `updated_at` :
 *  1. `list` : factures créées ou modifiées (paiement, avoir, changement de statut…) ;
 *  2. `changelog` : factures supprimées (invisibles pour le filtre `updated_at`) ;
 *  3. `lines` : pour les seules factures nouvelles ou modifiées, lignes, catégories analytiques (niveau
 *     facture, avec pondération) et date du dernier paiement (factures payées) ;
 *  4. `customers` : nom des clients encore inconnus.
 * Le travail avance par pages et l'état est enregistré après chaque page : un appel interrompu (délai de la
 * fonction) reprend au même curseur à l'appel suivant. Lecture seule : aucune écriture dans Pennylane.
 */

export type InvoiceSyncReader = PennylaneGetter & {
  getCurrentCompany(): Promise<{ id: string; name: string }>;
};

type Phase = "list" | "changelog" | "lines" | "customers" | "done";

export type InvoiceSyncRun = {
  mode: "incremental" | "full";
  /** Début de l'exécution (ISO) : devient le filigrane à la fin. */
  startedAt: string;
  updatedSince: string | null;
  /** Repli si Pennylane refuse le filtre `updated_at` : liste complète, sans retrait en fin. */
  unfiltered: boolean;
  phase: Phase;
  cursor: string | null;
  seenCursors: string[];
  scanned: number;
  deleted: number;
  linesRead: number;
  customersRead: number;
  /** Factures ou clients écartés après une erreur qui ne concerne qu'eux (absent des anciennes exécutions). */
  failureCount?: number;
  failures?: SyncFailure[];
};

export type SyncFailure = {
  kind: "lines" | "categories" | "payments" | "customer";
  id: string;
  reason: string;
};

export type InvoiceSyncStats = Omit<InvoiceSyncRun, "phase" | "cursor" | "seenCursors" | "startedAt"> & {
  removed: number;
  finishedAt: string;
};

export class InvoiceSyncConflict extends Error {}

/** Marge sur le filigrane : recouvre les écarts d'horloge (les écritures sont idempotentes). */
const WATERMARK_MARGIN_MS = 5 * 60_000;
const LINES_BATCH = 10;
const CUSTOMERS_BATCH = 20;
const MAX_FAILURES = 50;

/**
 * Erreur propre à une facture ou un client (droits sur ce document, réponse illisible…) : il est écarté
 * et signalé, la synchronisation continue. Les erreurs générales (réseau, jeton, limite de débit, panne
 * Pennylane) arrêtent l'appel : elles toucheraient tous les documents suivants, l'appel suivant reprend.
 */
function isRecordError(error: unknown): boolean {
  if (error instanceof PennylaneApiError) {
    const status = error.details.status;
    return status !== undefined && status !== 401 && status !== 429 && status < 500;
  }
  return error instanceof Error && !(error instanceof InvoiceSyncConflict);
}

function noteFailure(run: InvoiceSyncRun, failure: SyncFailure) {
  run.failureCount = (run.failureCount ?? 0) + 1;
  run.failures ??= [];
  if (run.failures.length < MAX_FAILURES)
    run.failures.push({ ...failure, reason: failure.reason.slice(0, 300) });
}

type State = typeof pennylaneInvoiceSync.$inferSelect;

async function loadState(db: Db, companyId: string): Promise<State | null> {
  const [row] = await db
    .select()
    .from(pennylaneInvoiceSync)
    .where(eq(pennylaneInvoiceSync.companyId, companyId));
  return row ?? null;
}

function freshRun(state: State | null, full: boolean, now: Date): InvoiceSyncRun {
  const incremental = !full && Boolean(state?.watermark);
  return {
    mode: incremental ? "incremental" : "full",
    startedAt: now.toISOString(),
    updatedSince: incremental ? (state?.watermark ?? null) : null,
    unfiltered: false,
    phase: "list",
    cursor: null,
    seenCursors: [],
    scanned: 0,
    deleted: 0,
    linesRead: 0,
    customersRead: 0,
    failureCount: 0,
    failures: [],
  };
}

/** Reprend l'exécution en cours, ou en démarre une. */
async function begin(
  db: Db,
  companyId: string,
  full: boolean,
  now: Date,
): Promise<{ run: InvoiceSyncRun; step: number }> {
  const state = await loadState(db, companyId);
  // Exécution en cours ou interrompue (délai de la fonction) : reprise au même curseur, sauf demande de
  // resynchronisation complète. Deux appels simultanés sont départagés par le verrou optimiste `step`.
  if (state?.status === "running" && state.run && !full) {
    return { run: state.run as InvoiceSyncRun, step: state.step };
  }
  const run = freshRun(state, full, now);
  const step = (state?.step ?? 0) + 1;
  await db
    .insert(pennylaneInvoiceSync)
    .values({ companyId, status: "running", run, step, updatedAt: now })
    .onConflictDoUpdate({
      target: pennylaneInvoiceSync.companyId,
      set: { status: "running", run, step, error: null, updatedAt: now },
    });
  return { run, step };
}

/** Enregistre l'avancement si personne n'a avancé l'exécution entre-temps (verrou optimiste). */
async function save(db: Db, companyId: string, step: number, run: InvoiceSyncRun): Promise<number> {
  const updated = await db
    .update(pennylaneInvoiceSync)
    .set({ run, step: step + 1, error: null, updatedAt: new Date() })
    .where(
      and(
        eq(pennylaneInvoiceSync.companyId, companyId),
        eq(pennylaneInvoiceSync.step, step),
        eq(pennylaneInvoiceSync.status, "running"),
      ),
    )
    .returning({ step: pennylaneInvoiceSync.step });
  if (updated.length !== 1) throw new InvoiceSyncConflict("Synchronisation déjà avancée par un autre appel.");
  return step + 1;
}

/** Une page de factures : écriture des en-têtes ; lignes marquées à relire si la facture a changé. */
async function listPage(db: Db, reader: InvoiceSyncReader, companyId: string, run: InvoiceSyncRun) {
  const seen = new Set(run.seenCursors);
  const filter = run.unfiltered ? undefined : updatedSinceFilter(run.updatedSince);
  let page: Awaited<ReturnType<typeof readPage>>;
  try {
    page = await readPage(reader, "/customer_invoices", filter ? { filter } : {}, run.cursor, seen);
  } catch (error) {
    if (filter && run.cursor === null && isFilterRejected(error)) {
      run.unfiltered = true;
      return;
    }
    throw error;
  }
  const now = new Date();
  const rows = page.items.flatMap((item) => {
    const values = toInvoiceValues(item);
    return values ? [{ ...values, companyId, seenAt: now, syncedAt: now, linesStale: true }] : [];
  });
  run.scanned += page.items.length;
  if (rows.length > 0) {
    await db
      .insert(pennylaneInvoice)
      .values(rows)
      .onConflictDoUpdate({
        target: [pennylaneInvoice.companyId, pennylaneInvoice.invoiceId],
        set: {
          invoiceNumber: sql`excluded.invoice_number`,
          label: sql`excluded.label`,
          status: sql`excluded.status`,
          draft: sql`excluded.draft`,
          creditNote: sql`excluded.credit_note`,
          paid: sql`excluded.paid`,
          customerId: sql`excluded.customer_id`,
          currency: sql`excluded.currency`,
          exchangeRate: sql`excluded.exchange_rate`,
          invoiceDate: sql`excluded.invoice_date`,
          dueDate: sql`excluded.due_date`,
          amountInclVat: sql`excluded.amount_incl_vat`,
          amountExVat: sql`excluded.amount_ex_vat`,
          amountVat: sql`excluded.amount_vat`,
          remainingInclVat: sql`excluded.remaining_incl_vat`,
          amountInclVatEur: sql`excluded.amount_incl_vat_eur`,
          amountVatEur: sql`excluded.amount_vat_eur`,
          creditedInvoiceId: sql`excluded.credited_invoice_id`,
          externalReference: sql`excluded.external_reference`,
          pdfInvoiceSubject: sql`excluded.pdf_invoice_subject`,
          pennylaneCreatedAt: sql`excluded.pennylane_created_at`,
          archivedAt: sql`excluded.archived_at`,
          raw: sql`excluded.raw`,
          // Lignes relues seulement si la facture a changé côté Pennylane (ou jamais lues).
          // Les lignes en échec (`lines_synced_at` nul) sont retentées quand la facture repasse dans la liste.
          linesStale: sql`${pennylaneInvoice.linesStale} OR ${pennylaneInvoice.linesSyncedAt} IS NULL OR ${pennylaneInvoice.pennylaneUpdatedAt} IS DISTINCT FROM excluded.pennylane_updated_at`,
          pennylaneUpdatedAt: sql`excluded.pennylane_updated_at`,
          seenAt: sql`excluded.seen_at`,
          syncedAt: sql`excluded.synced_at`,
        },
      });
  }
  run.cursor = page.next;
  run.seenCursors = [...seen];
  if (run.cursor === null) {
    run.seenCursors = [];
    run.phase = run.mode === "incremental" ? "changelog" : "lines";
  }
}

/** Une page du journal des suppressions. */
async function changelogPage(db: Db, reader: InvoiceSyncReader, companyId: string, run: InvoiceSyncRun) {
  const seen = new Set(run.seenCursors);
  const result = await fetchDeletedInvoiceIds(
    reader,
    run.updatedSince as string,
    { maxPages: 1 },
    run.cursor,
    seen,
  );
  for (const id of new Set(result.ids)) {
    const removed = await db
      .delete(pennylaneInvoice)
      .where(and(eq(pennylaneInvoice.companyId, companyId), eq(pennylaneInvoice.invoiceId, id)))
      .returning({ id: pennylaneInvoice.invoiceId });
    run.deleted += removed.length;
  }
  run.cursor = result.next;
  run.seenCursors = [...seen];
  if (run.cursor === null) {
    run.seenCursors = [];
    run.phase = "lines";
  }
}

/** Lit toutes les pages d'une sous-liste (lignes d'une facture). */
async function allItems(reader: InvoiceSyncReader, path: string): Promise<Raw[]> {
  const items: Raw[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const result: Awaited<ReturnType<typeof readPage>> = await readPage(reader, path, {}, cursor, seen);
    items.push(...result.items);
    if (result.next === null) return items;
    cursor = result.next;
  }
  throw new Error(`Pagination Pennylane trop longue : ${path}`);
}

/** Relit lignes, catégories analytiques et date de paiement d'un lot de factures marquées à relire. */
async function linesBatch(db: Db, reader: InvoiceSyncReader, companyId: string, run: InvoiceSyncRun) {
  const stale = await db
    .select({
      invoiceId: pennylaneInvoice.invoiceId,
      draft: pennylaneInvoice.draft,
      paid: pennylaneInvoice.paid,
      status: pennylaneInvoice.status,
    })
    .from(pennylaneInvoice)
    .where(and(eq(pennylaneInvoice.companyId, companyId), eq(pennylaneInvoice.linesStale, true)))
    .orderBy(pennylaneInvoice.invoiceId)
    .limit(LINES_BATCH);
  if (stale.length === 0) {
    run.phase = "customers";
    return;
  }
  for (const { invoiceId, draft, paid, status } of stale) {
    const base = `/customer_invoices/${encodeURIComponent(invoiceId)}`;
    let items: Raw[] = [];
    try {
      items = await allItems(reader, `${base}/invoice_lines`);
    } catch (error) {
      // Facture supprimée entre la liste et la lecture des lignes : retirée.
      if (error instanceof PennylaneApiError && error.details.status === 404) {
        await db
          .delete(pennylaneInvoice)
          .where(and(eq(pennylaneInvoice.companyId, companyId), eq(pennylaneInvoice.invoiceId, invoiceId)));
        run.deleted += 1;
        continue;
      }
      if (!isRecordError(error)) throw error;
      // Lignes illisibles pour cette facture seule : en-tête gardé, lignes non mises à jour
      // (`lines_synced_at` nul), nouvelle tentative au prochain passage de la facture dans la liste.
      noteFailure(run, {
        kind: "lines",
        id: invoiceId,
        reason: error instanceof Error ? error.message : String(error),
      });
      await db
        .update(pennylaneInvoice)
        .set({ linesStale: false, linesSyncedAt: null })
        .where(and(eq(pennylaneInvoice.companyId, companyId), eq(pennylaneInvoice.invoiceId, invoiceId)));
      continue;
    }
    // Analytique et paiement : une erreur propre à la facture n'empêche pas d'enregistrer ses lignes ; la valeur
    // précédente est gardée et la facture sera relue (`lines_synced_at` nul) à la prochaine synchronisation complète.
    let complete = true;
    const optional = async <T>(
      kind: "categories" | "payments",
      read: () => Promise<T>,
    ): Promise<T | undefined> => {
      try {
        return await read();
      } catch (error) {
        if (!isRecordError(error)) throw error;
        complete = false;
        noteFailure(run, {
          kind,
          id: invoiceId,
          reason: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
    };
    // Brouillon : ni analytique ni paiement (Pennylane renvoie des listes vides).
    const categoryItems = draft
      ? []
      : await optional("categories", () => allItems(reader, `${base}/categories`));
    // Date de paiement comme l'export CSV historique : dernier paiement de la facture payée.
    const paidDate =
      draft || !(paid || status === "partially_paid")
        ? null
        : await optional("payments", async () =>
            latestPaymentDate(await allItems(reader, `${base}/payments`)),
          );
    // Un identifiant de ligne en double dans la réponse ferait échouer l'insertion : la dernière occurrence gagne.
    const byId = new Map<string, InvoiceLineValues>();
    items.forEach((item, index) => {
      const values = toLineValues(item, index);
      if (values) byId.set(values.lineId, values);
    });
    const lines = [...byId.values()].map((values) => ({ ...values, companyId, invoiceId }));
    const categoriesById = new Map<string, CategoryValues>();
    for (const item of categoryItems ?? []) {
      const values = toCategoryValues(item);
      if (values) categoriesById.set(values.categoryId, values);
    }
    const categories = [...categoriesById.values()].map((values) => ({ ...values, companyId, invoiceId }));
    await db.transaction(async (tx) => {
      await tx
        .delete(pennylaneInvoiceLine)
        .where(
          and(eq(pennylaneInvoiceLine.companyId, companyId), eq(pennylaneInvoiceLine.invoiceId, invoiceId)),
        );
      if (lines.length > 0) {
        // Une ligne déplacée d'une facture à l'autre (rare) garde son identifiant : la dernière gagne.
        await tx
          .insert(pennylaneInvoiceLine)
          .values(lines)
          .onConflictDoUpdate({
            target: [pennylaneInvoiceLine.companyId, pennylaneInvoiceLine.lineId],
            set: {
              invoiceId: sql`excluded.invoice_id`,
              position: sql`excluded.position`,
              label: sql`excluded.label`,
              description: sql`excluded.description`,
              productId: sql`excluded.product_id`,
              quantity: sql`excluded.quantity`,
              unit: sql`excluded.unit`,
              unitPrice: sql`excluded.unit_price`,
              vatRate: sql`excluded.vat_rate`,
              currency: sql`excluded.currency`,
              amountInclVat: sql`excluded.amount_incl_vat`,
              amountExVat: sql`excluded.amount_ex_vat`,
              amountVat: sql`excluded.amount_vat`,
              periodStart: sql`excluded.period_start`,
              periodEnd: sql`excluded.period_end`,
              raw: sql`excluded.raw`,
            },
          });
      }
      if (categoryItems !== undefined) {
        await tx
          .delete(pennylaneInvoiceCategory)
          .where(
            and(
              eq(pennylaneInvoiceCategory.companyId, companyId),
              eq(pennylaneInvoiceCategory.invoiceId, invoiceId),
            ),
          );
        if (categories.length > 0) await tx.insert(pennylaneInvoiceCategory).values(categories);
      }
      await tx
        .update(pennylaneInvoice)
        .set({
          linesStale: false,
          linesSyncedAt: complete ? new Date() : null,
          ...(paidDate === undefined ? {} : { paidDate }),
        })
        .where(and(eq(pennylaneInvoice.companyId, companyId), eq(pennylaneInvoice.invoiceId, invoiceId)));
    });
    run.linesRead += 1;
  }
}

/** Lit un lot de clients encore absents de `pennylane_customer` (tous, une fois, en resynchronisation complète). */
async function customersBatch(db: Db, reader: InvoiceSyncReader, companyId: string, run: InvoiceSyncRun) {
  const missing = await db
    .selectDistinct({ customerId: pennylaneInvoice.customerId })
    .from(pennylaneInvoice)
    .leftJoin(
      pennylaneCustomer,
      and(
        eq(pennylaneCustomer.companyId, pennylaneInvoice.companyId),
        eq(pennylaneCustomer.customerId, pennylaneInvoice.customerId),
      ),
    )
    .where(
      and(
        eq(pennylaneInvoice.companyId, companyId),
        sql`${pennylaneInvoice.customerId} IS NOT NULL`,
        // En complet, les clients déjà connus sont relus aussi (conditions de paiement, adresse modifiées).
        run.mode === "full"
          ? or(isNull(pennylaneCustomer.customerId), lt(pennylaneCustomer.syncedAt, new Date(run.startedAt)))
          : isNull(pennylaneCustomer.customerId),
      ),
    )
    .limit(CUSTOMERS_BATCH);
  if (missing.length === 0) {
    run.phase = "done";
    return;
  }
  for (const { customerId } of missing) {
    if (!customerId) continue;
    let raw: Raw = {};
    try {
      raw = (await reader.get<Raw>(`/customers/${encodeURIComponent(customerId)}`)) ?? {};
    } catch (error) {
      // Client supprimé ou illisible : gardé sans nom pour ne pas le relire à chaque passage.
      const missing = error instanceof PennylaneApiError && error.details.status === 404;
      if (!missing && !isRecordError(error)) throw error;
      if (!missing) {
        noteFailure(run, {
          kind: "customer",
          id: customerId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const values = toCustomerValues(customerId, raw);
    await db
      .insert(pennylaneCustomer)
      .values({ ...values, companyId, syncedAt: new Date() })
      .onConflictDoUpdate({
        target: [pennylaneCustomer.companyId, pennylaneCustomer.customerId],
        set: {
          name: values.name,
          vatNumber: values.vatNumber,
          paymentConditions: values.paymentConditions,
          billingCity: values.billingCity,
          billingCountry: values.billingCountry,
          raw: values.raw,
          syncedAt: new Date(),
        },
      });
    run.customersRead += 1;
  }
}

/** Fin d'exécution : retrait des factures non revues (complet), filigrane, statistiques. */
async function finish(
  db: Db,
  companyId: string,
  step: number,
  run: InvoiceSyncRun,
): Promise<InvoiceSyncStats> {
  const now = new Date();
  return db.transaction(async (tx) => {
    let removed = 0;
    if (run.mode === "full" && !run.unfiltered) {
      const rows = await tx
        .delete(pennylaneInvoice)
        .where(
          and(
            eq(pennylaneInvoice.companyId, companyId),
            lt(pennylaneInvoice.seenAt, new Date(run.startedAt)),
          ),
        )
        .returning({ id: pennylaneInvoice.invoiceId });
      removed = rows.length;
    }
    const { phase: _p, cursor: _c, seenCursors: _s, startedAt: _a, ...counts } = run;
    const stats: InvoiceSyncStats = { ...counts, removed, finishedAt: now.toISOString() };
    const updated = await tx
      .update(pennylaneInvoiceSync)
      .set({
        watermark: new Date(Date.parse(run.startedAt) - WATERMARK_MARGIN_MS).toISOString(),
        status: "idle",
        run: null,
        step: step + 1,
        error: null,
        lastSyncAt: now,
        ...(run.mode === "full" ? { lastFullSyncAt: now } : {}),
        lastStats: stats,
        updatedAt: now,
      })
      .where(
        and(
          eq(pennylaneInvoiceSync.companyId, companyId),
          eq(pennylaneInvoiceSync.step, step),
          eq(pennylaneInvoiceSync.status, "running"),
        ),
      )
      .returning({ step: pennylaneInvoiceSync.step });
    if (updated.length !== 1)
      throw new InvoiceSyncConflict("Synchronisation déjà terminée par un autre appel.");
    return stats;
  });
}

export type InvoiceSyncResult = {
  complete: boolean;
  phase: Phase;
  mode: InvoiceSyncRun["mode"];
  run: InvoiceSyncRun;
  stats: InvoiceSyncStats | null;
};

/**
 * Avance la synchronisation jusqu'à `deadline` (horodatage ms), puis rend la main : l'appel suivant
 * reprend où celui-ci s'est arrêté. `full` force une resynchronisation complète.
 */
export async function syncPennylaneInvoices(
  db: Db,
  reader: InvoiceSyncReader,
  input: { companyId: string; deadline: number; full?: boolean },
): Promise<InvoiceSyncResult> {
  const { companyId } = input;
  let { run, step } = await begin(db, companyId, Boolean(input.full), new Date());
  if (run.phase === "list" && run.cursor === null && run.scanned === 0) {
    const company = await reader.getCurrentCompany();
    if (String(company.id) !== companyId)
      throw new Error("Société Pennylane différente de la configuration.");
  }
  try {
    // Au moins une étape par appel, même délai dépassé : chaque appel fait avancer l'exécution.
    let steps = 0;
    while (run.phase !== "done") {
      if (steps > 0 && Date.now() > input.deadline) {
        return { complete: false, phase: run.phase, mode: run.mode, run, stats: null };
      }
      steps += 1;
      if (run.phase === "list") await listPage(db, reader, companyId, run);
      else if (run.phase === "changelog") await changelogPage(db, reader, companyId, run);
      else if (run.phase === "lines") await linesBatch(db, reader, companyId, run);
      else await customersBatch(db, reader, companyId, run);
      step = await save(db, companyId, step, run);
    }
    const stats = await finish(db, companyId, step, run);
    return { complete: true, phase: "done", mode: run.mode, run, stats };
  } catch (error) {
    if (!(error instanceof InvoiceSyncConflict)) {
      await db
        .update(pennylaneInvoiceSync)
        .set({ error: error instanceof Error ? error.message.slice(0, 1000) : String(error) })
        .where(eq(pennylaneInvoiceSync.companyId, companyId));
    }
    throw error;
  }
}
