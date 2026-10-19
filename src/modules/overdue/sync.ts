import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { IsoDate } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import type { Db } from "@/lib/db";
import { overdueCorrection, overdueInvoice, overduePaymentDate, overdueSyncState } from "@/lib/db/schema";
import { PennylaneApiError } from "@/lib/integrations/pennylane/client";
import {
  fetchCustomerName,
  fetchDeletedInvoiceIds,
  fetchInvoiceLines,
  isFilterRejected,
  listFilter,
  type OverdueCandidate,
  type PennylaneGetter,
  readPage,
  triageInvoice,
} from "@/lib/integrations/pennylane/overdue";
import { OverdueError } from "./errors";
import { closePaymentRows, writePaymentRows } from "./payment-dates";
import {
  beginRun,
  getSyncState,
  loadRun,
  noteError,
  SyncConflict,
  type SyncStateRow,
  saveRun,
} from "./sync-store";
import type { InvoiceLine, SyncAnomaly, SyncStats } from "./types";
import { toPaymentInvoice } from "./validation";

/**
 * Synchronisation incrémentale des factures échues Pennylane → `overdue_invoice`.
 *
 * Première fois (ou « Resynchroniser tout ») : liste complète des factures
 * échues et ouvertes ; ce qui n'y figure plus est retiré. Ensuite, trois lectures
 * bornées depuis le filigrane :
 *  1. `updated` : factures modifiées depuis la dernière synchronisation, quel que
 *     soit leur statut (révèle paiements, annulations, reports d'échéance) ;
 *  2. `due` : factures devenues échues depuis (l'échéance passe sans modification) ;
 *  3. `changelog` : suppressions (invisibles pour un filtre `updated_at`).
 * Le travail est découpé en lots (`runBatch`) : l'état est persisté entre deux
 * appels et le navigateur relance jusqu'à la fin. Les lignes et le nom du client
 * ne sont lus que pour les factures nouvelles ou dont le total a changé.
 */

export type SyncReader = PennylaneGetter & {
  getCurrentCompany(): Promise<{ id: string; name: string }>;
};

export type Pass = "all" | "updated" | "due" | "changelog";

export type SyncRun = {
  mode: "incremental" | "full";
  asOfDate: IsoDate;
  /** Début de l'exécution (UTC ISO) : devient le filigrane à la fin. */
  startedAt: string;
  updatedSince: string | null;
  dueFrom: IsoDate | null;
  statusFilter: boolean;
  /** Repli : seul `date` est filtré côté Pennylane (absent dans les anciennes exécutions). */
  broadFilter?: boolean;
  passes: Pass[];
  pass: number;
  cursor: string | null;
  seenCursors: string[];
  phase: "list" | "details" | "complete";
  scanned: number;
  keep: OverdueCandidate[];
  dropIds: string[];
  deletedIds: string[];
  nextKeep: number;
  customers: Record<string, string>;
  anomalies: SyncAnomaly[];
  anomalyCount: number;
  added: number;
  updated: number;
};

export type SyncBudget = { maxPages?: number; maxInvoices?: number; deadline?: number };

/** Marge sur le filigrane : recouvre les écarts d'horloge avec Pennylane (upserts idempotents). */
const WATERMARK_MARGIN_MS = 5 * 60_000;
const MAX_ANOMALIES = 50;

export async function startRun(
  reader: SyncReader,
  input: { state: SyncStateRow | null; today: IsoDate; now: Date; full: boolean; companyId: string },
): Promise<SyncRun> {
  const company = await reader.getCurrentCompany();
  if (String(company.id) !== input.companyId)
    throw new OverdueError("companyMismatch", "Société Pennylane différente de la configuration.");
  const { state } = input;
  const full = input.full || !state?.watermark || !state.lastAsOfDate;
  const passes: Pass[] = full
    ? ["all"]
    : [
        "updated",
        ...(state?.lastAsOfDate && state.lastAsOfDate < input.today ? (["due"] as Pass[]) : []),
        "changelog",
      ];
  return {
    mode: full ? "full" : "incremental",
    asOfDate: input.today,
    startedAt: input.now.toISOString(),
    updatedSince: full ? null : (state?.watermark ?? null),
    dueFrom: full ? null : (state?.lastAsOfDate ?? null),
    statusFilter: true,
    passes,
    pass: 0,
    cursor: null,
    seenCursors: [],
    phase: "list",
    scanned: 0,
    keep: [],
    dropIds: [],
    deletedIds: [],
    nextKeep: 0,
    customers: {},
    anomalies: [],
    anomalyCount: 0,
    added: 0,
    updated: 0,
  };
}

function filterFor(run: SyncRun, kind: Pass): string {
  const broad = run.broadFilter === true;
  if (kind === "updated") {
    return listFilter({
      kind: "updated",
      updatedSince: run.updatedSince as string,
      today: run.asOfDate,
      broad,
    });
  }
  if (kind === "due") {
    return listFilter({
      kind: "due",
      today: run.asOfDate,
      dueFrom: run.dueFrom as IsoDate,
      statusFilter: run.statusFilter,
      broad,
    });
  }
  return listFilter({ kind: "all", today: run.asOfDate, statusFilter: run.statusFilter, broad });
}

/** Lectures de liste : avance `run` sans écrire en base. Rend la main au budget atteint. */
async function listPhase(reader: SyncReader, run: SyncRun, budget: SyncBudget): Promise<void> {
  let pages = 0;
  const maxPages = budget.maxPages ?? Number.POSITIVE_INFINITY;
  const outOfTime = () => budget.deadline !== undefined && Date.now() > budget.deadline;
  const kept = new Map(run.keep.map((c) => [c.id, c]));
  const seen = new Set(run.seenCursors);
  while (run.pass < run.passes.length) {
    if (pages >= maxPages || (pages > 0 && outOfTime())) break;
    const kind = run.passes[run.pass];
    if (kind === "changelog") {
      const result = await fetchDeletedInvoiceIds(
        reader,
        run.updatedSince as string,
        { maxPages: 1 },
        run.cursor,
        seen,
      );
      pages += 1;
      run.deletedIds.push(...result.ids);
      run.cursor = result.next;
    } else {
      let page: Awaited<ReturnType<typeof readPage>>;
      try {
        page = await readPage(
          reader,
          "/customer_invoices",
          { filter: filterFor(run, kind) },
          run.cursor,
          seen,
        );
      } catch (error) {
        // Filtre refusé : relance d'abord sans `status`, puis avec le seul champ `date`.
        // Le contrôle local reste exact.
        if (run.cursor === null && isFilterRejected(error)) {
          if (run.statusFilter && kind !== "updated") {
            run.statusFilter = false;
            continue;
          }
          if (!run.broadFilter) {
            run.broadFilter = true;
            continue;
          }
        }
        throw error;
      }
      pages += 1;
      for (const raw of page.items) {
        run.scanned += 1;
        const triage = triageInvoice(raw, run.asOfDate);
        if (triage.kind === "keep") {
          kept.set(triage.invoice.id, triage.invoice);
          run.dropIds = run.dropIds.filter((id) => id !== triage.invoice.id);
        } else if (triage.kind === "drop") {
          kept.delete(triage.id);
          run.dropIds.push(triage.id);
        } else {
          run.anomalyCount += 1;
          if (run.anomalies.length < MAX_ANOMALIES) {
            run.anomalies.push({ invoiceId: triage.id, invoiceNumber: triage.number, reason: triage.reason });
          }
        }
      }
      run.cursor = page.next;
    }
    if (run.cursor === null) {
      run.pass += 1;
      seen.clear();
    }
  }
  run.keep = [...kept.values()].sort((a, b) => Number(a.id) - Number(b.id));
  run.seenCursors = [...seen];
  if (run.pass >= run.passes.length) run.phase = "details";
}

type InvoiceRow = typeof overdueInvoice.$inferSelect;

const sameLines = (a: InvoiceLine[], b: InvoiceLine[]) => JSON.stringify(a) === JSON.stringify(b);

/** Lit (si nécessaire) client et lignes, puis écrit la facture. */
async function upsertCandidate(
  db: Db,
  reader: SyncReader,
  run: SyncRun,
  companyId: string,
  candidate: OverdueCandidate,
  existing: InvoiceRow | undefined,
  hasCorrection: boolean,
  now: Date,
): Promise<void> {
  let customer = run.customers[candidate.customerId];
  if (customer === undefined && existing?.customerId === candidate.customerId && existing.customer) {
    customer = existing.customer;
  }
  if (customer === undefined) {
    try {
      customer = (await fetchCustomerName(reader, candidate.customerId)) || `Client #${candidate.customerId}`;
    } catch (error) {
      if (!(error instanceof PennylaneApiError && error.details.status === 404)) throw error;
      customer = `Client #${candidate.customerId}`;
    }
  }
  run.customers[candidate.customerId] = customer;

  const existingLines = (existing?.lines ?? []) as InvoiceLine[];
  const needLines = !existing || !new D(existing.total).eq(candidate.total) || existingLines.length === 0;
  let lines = existingLines;
  if (needLines) {
    lines = (await fetchInvoiceLines(reader, candidate.id, candidate.total)) ?? [];
    if (lines.length === 0) {
      run.anomalyCount += 1;
      if (run.anomalies.length < MAX_ANOMALIES) {
        run.anomalies.push({
          invoiceId: candidate.id,
          invoiceNumber: candidate.number,
          reason: "Lignes de facture inexploitables : listée sans détail de ligne",
        });
      }
    }
  }

  const values = {
    companyId,
    invoiceId: candidate.id,
    invoiceNumber: candidate.number,
    customerId: candidate.customerId,
    customer,
    currency: candidate.currency,
    invoiceDate: candidate.invoiceDate,
    dueDate: candidate.dueDate,
    total: candidate.total,
    remaining: candidate.remaining,
    lines,
    pennylaneUpdatedAt: candidate.updatedAt,
    syncedAt: now,
  };
  const changed =
    !existing ||
    existing.invoiceNumber !== values.invoiceNumber ||
    existing.customer !== values.customer ||
    existing.dueDate !== values.dueDate ||
    existing.currency !== values.currency ||
    Number(existing.total) !== Number(values.total) ||
    Number(existing.remaining) !== Number(values.remaining) ||
    !sameLines(existingLines, lines);
  if (!changed) return;
  await db.transaction(async (tx) => {
    if (existing) {
      await tx
        .update(overdueInvoice)
        .set(values)
        .where(and(eq(overdueInvoice.companyId, companyId), eq(overdueInvoice.invoiceId, candidate.id)));
    } else {
      await tx.insert(overdueInvoice).values({ ...values, firstSeenAt: now });
    }
    if (hasCorrection) {
      // Facture déjà validée dont une donnée a changé (solde, lignes) ou qui revient en retard :
      // la table Power BI reste alignée sur la facture.
      const [correction] = await tx
        .select()
        .from(overdueCorrection)
        .where(
          and(eq(overdueCorrection.companyId, companyId), eq(overdueCorrection.invoiceId, candidate.id)),
        );
      const [previous] = await tx
        .select({ validatedBy: overduePaymentDate.validatedBy, validatedAt: overduePaymentDate.validatedAt })
        .from(overduePaymentDate)
        .where(
          and(
            eq(overduePaymentDate.companyId, companyId),
            eq(overduePaymentDate.pennylaneInvoiceId, candidate.id),
          ),
        )
        .limit(1);
      if (correction && previous) {
        const [row] = await tx
          .select()
          .from(overdueInvoice)
          .where(and(eq(overdueInvoice.companyId, companyId), eq(overdueInvoice.invoiceId, candidate.id)));
        await writePaymentRows(tx, {
          invoice: toPaymentInvoice(row),
          expectedDate: correction.expectedDate,
          revision: correction.revision,
          actor: previous.validatedBy,
          validatedAt: previous.validatedAt,
        });
      }
    }
  });
  if (existing) run.updated += 1;
  else run.added += 1;
}

async function detailsPhase(
  db: Db,
  reader: SyncReader,
  run: SyncRun,
  companyId: string,
  budget: SyncBudget,
  now: Date,
): Promise<void> {
  const maxInvoices = budget.maxInvoices ?? Number.POSITIVE_INFINITY;
  const slice = run.keep.slice(run.nextKeep, run.nextKeep + Math.min(maxInvoices, 200));
  if (slice.length > 0) {
    const ids = slice.map((c) => c.id);
    const rows = await db
      .select()
      .from(overdueInvoice)
      .where(and(eq(overdueInvoice.companyId, companyId), inArray(overdueInvoice.invoiceId, ids)));
    const corrected = await db
      .select({ invoiceId: overdueCorrection.invoiceId })
      .from(overdueCorrection)
      .where(and(eq(overdueCorrection.companyId, companyId), inArray(overdueCorrection.invoiceId, ids)));
    const existing = new Map(rows.map((r) => [r.invoiceId, r]));
    const correctedIds = new Set(corrected.map((r) => r.invoiceId));
    let processed = 0;
    for (const candidate of slice) {
      if (processed > 0 && budget.deadline !== undefined && Date.now() > budget.deadline) return;
      await upsertCandidate(
        db,
        reader,
        run,
        companyId,
        candidate,
        existing.get(candidate.id),
        correctedIds.has(candidate.id),
        now,
      );
      run.nextKeep += 1;
      processed += 1;
    }
  }
  if (run.nextKeep >= run.keep.length) run.phase = "complete";
}

/** Retire les factures sorties des retards, puis consigne la fin dans l'état de synchronisation. */
async function finalize(
  db: Db,
  run: SyncRun,
  companyId: string,
  step: number,
  now: Date,
): Promise<SyncStats> {
  const keepIds = new Set(run.keep.map((c) => c.id));
  return db.transaction(async (tx) => {
    const local = await tx
      .select({ invoiceId: overdueInvoice.invoiceId })
      .from(overdueInvoice)
      .where(eq(overdueInvoice.companyId, companyId));
    const localIds = local.map((r) => r.invoiceId);
    const toDrop =
      run.mode === "full"
        ? localIds.filter((id) => !keepIds.has(id))
        : localIds.filter(
            (id) => !keepIds.has(id) && (run.dropIds.includes(id) || run.deletedIds.includes(id)),
          );
    let dropped = 0;
    if (toDrop.length > 0) {
      const removed = await tx
        .delete(overdueInvoice)
        .where(and(eq(overdueInvoice.companyId, companyId), inArray(overdueInvoice.invoiceId, toDrop)))
        .returning({ invoiceId: overdueInvoice.invoiceId });
      dropped = removed.length;
      await closePaymentRows(tx, companyId, toDrop, now);
    }
    const stats: SyncStats = {
      mode: run.mode,
      scanned: run.scanned,
      added: run.added,
      updated: run.updated,
      dropped,
      anomalies: run.anomalyCount,
      anomalyList: run.anomalies,
    };
    const watermark = new Date(Date.parse(run.startedAt) - WATERMARK_MARGIN_MS).toISOString();
    const updated = await tx
      .update(overdueSyncState)
      .set({
        watermark,
        lastAsOfDate: run.asOfDate,
        lastSyncAt: now,
        ...(run.mode === "full" ? { lastFullSyncAt: now } : {}),
        lastStats: stats,
        status: "idle",
        run: null,
        step: step + 1,
        error: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(overdueSyncState.companyId, companyId),
          eq(overdueSyncState.step, step),
          eq(overdueSyncState.status, "running"),
        ),
      )
      .returning({ initial: overdueSyncState.initialSyncAt });
    if (updated.length !== 1) throw new SyncConflict("Synchronisation déjà avancée par une autre session.");
    if (!updated[0].initial) {
      await tx
        .update(overdueSyncState)
        .set({ initialSyncAt: now })
        .where(eq(overdueSyncState.companyId, companyId));
    }
    return stats;
  });
}

export type BatchResult = {
  step: number;
  run: SyncRun;
  complete: boolean;
  stats: SyncStats | null;
};

/** Avance l'exécution d'un lot borné, la persiste, ou la termine. */
export async function runBatch(
  db: Db,
  reader: SyncReader,
  input: { companyId: string; step: number; run: SyncRun; budget?: SyncBudget; now?: () => Date },
): Promise<BatchResult> {
  const clock = input.now ?? (() => new Date());
  const { companyId, run } = input;
  const budget = input.budget ?? {};
  try {
    if (run.phase === "list") await listPhase(reader, run, budget);
    if (run.phase === "details") await detailsPhase(db, reader, run, companyId, budget, clock());
    if (run.phase === "complete") {
      const stats = await finalize(db, run, companyId, input.step, clock());
      return { step: input.step + 1, run, complete: true, stats };
    }
    return {
      step: await saveRun(db, companyId, input.step, run, clock()),
      run,
      complete: false,
      stats: null,
    };
  } catch (error) {
    if (!(error instanceof SyncConflict)) {
      await noteError(db, companyId, error instanceof Error ? error.message : String(error));
    }
    throw error;
  }
}

/**
 * Point d'entrée d'un cycle : démarre ou reprend, puis exécute un lot.
 * `full` force une resynchronisation complète (remplace l'exécution en cours).
 */
export async function syncOnce(
  db: Db,
  reader: SyncReader,
  input: {
    companyId: string;
    actor: string;
    today: IsoDate;
    full?: boolean;
    resume?: boolean;
    budget?: SyncBudget;
    now?: () => Date;
  },
): Promise<(BatchResult | { complete: true; stats: null; step: number; run: null }) & { joined: boolean }> {
  const clock = input.now ?? (() => new Date());
  let current: { run: SyncRun; step: number; joined: boolean } | null = null;
  if (input.resume) {
    const loaded = await loadRun(db, input.companyId);
    if (!loaded) return { complete: true, stats: null, step: 0, run: null, joined: true };
    current = { ...loaded, joined: true };
  }
  if (!current) {
    const state = await getSyncState(db, input.companyId);
    current = await beginRun(db, {
      companyId: input.companyId,
      actor: input.actor,
      force: input.full,
      now: clock(),
      fresh: () =>
        startRun(reader, {
          state,
          today: input.today,
          now: clock(),
          full: Boolean(input.full),
          companyId: input.companyId,
        }),
    });
  }
  const result = await runBatch(db, reader, {
    companyId: input.companyId,
    step: current.step,
    run: current.run,
    budget: input.budget,
    now: clock,
  });
  return { ...result, joined: current.joined };
}
