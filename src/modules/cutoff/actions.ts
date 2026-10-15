"use server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { lastDay } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { getDb } from "@/lib/db";
import { auditLog, cutoffDraft } from "@/lib/db/schema";
import {
  PennylaneClient,
  pennylaneStatus,
  validatePennylaneConfig,
} from "@/lib/integrations/pennylane/client";
import {
  detectPreviousFae,
  faeRowsFromLedger,
  loadFaeLedgerLines,
} from "@/lib/integrations/pennylane/cutoff-ledger";
import {
  dbPublicationRegistry,
  publicationScope,
} from "@/lib/integrations/pennylane/cutoff-publication-registry";
import type { PreparedPublication } from "@/lib/integrations/pennylane/cutoff-publishing";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireUser } from "@/lib/server/session";
import { activeFaeValidation, buildAccrualRows, replaceFaeAccruals } from "./accruals";
import { checkBalance } from "./core/journal";
import type { ActionCode, Row } from "./core/types";
import { buildVatReferential } from "./core/vat";
import { engines } from "./engines";
import {
  checkEntry,
  type EntryCheck,
  type EntryPreview,
  loadDraft,
  type PublishOutcome,
  prepareEntry,
  publishStep,
  runDraft,
  writeGuard,
} from "./entry";

const actionSchema = z.enum(["PCA", "FAE", "AAE"]);
const entrySchema = z.enum(["PCA", "FAE"]);
const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

/** Client Pennylane lecture / écriture, ou la raison pour laquelle il est inutilisable. */
function pennylane(): { client: PennylaneClient; error: null } | { client: null; error: string } {
  try {
    const client = new PennylaneClient();
    validatePennylaneConfig(client.config);
    return { client, error: null };
  } catch (error) {
    return { client: null, error: error instanceof Error ? error.message : "Pennylane indisponible." };
  }
}

async function vatFor(db: Awaited<ReturnType<typeof getDb>>, action: ActionCode) {
  if (action === "PCA") return { vat: {}, snapshot: null, lines: [] };
  const facts = await loadFactRevenue(db);
  return { vat: buildVatReferential(facts.lines), snapshot: facts.snapshot, lines: facts.lines };
}

export async function cutoffState(action: ActionCode, month: string) {
  await requireUser();
  actionSchema.parse(action);
  monthSchema.parse(month);
  const db = await getDb();
  const draft = await loadDraft(db, action as "PCA", month);
  const { vat, snapshot } = await vatFor(db, action);
  return {
    rows: draft.rows,
    revision: draft.revision,
    vat,
    snapshot,
    pennylane: pennylaneStatus(),
    faeValidation: action === "FAE" ? await activeFaeValidation(db, month) : null,
  };
}

export async function saveCutoff(action: ActionCode, month: string, revision: number, rows: Row[]) {
  const user = await requireUser();
  actionSchema.parse(action);
  monthSchema.parse(month);
  z.number().int().nonnegative().parse(revision);
  const parsed = z
    .array(z.record(z.string().max(120), z.string().max(3000).nullable()))
    .max(20000)
    .parse(rows);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const where = and(eq(cutoffDraft.action, action), eq(cutoffDraft.month, month));
    const [before] = await tx.select().from(cutoffDraft).where(where).for("update");
    if ((before?.revision ?? 0) !== revision)
      throw new Error("Ce brouillon a été modifié entre-temps. Rechargez avant d'enregistrer.");
    const values = {
      action,
      month,
      revision: revision + 1,
      payload: { rows: parsed },
      updatedBy: user.email,
      updatedAt: new Date(),
    };
    if (before) await tx.update(cutoffDraft).set(values).where(where);
    else await tx.insert(cutoffDraft).values(values);
    await tx.insert(auditLog).values({
      actor: user.email,
      module: "cutoff",
      action: "draft.save",
      entity: action,
      entityId: month,
      before: before?.payload,
      after: values.payload,
    });
  });
  return { revision: revision + 1 };
}

/** Simulation locale de l'AAE (aucune écriture envoyée à Pennylane). PCA et FAE passent par `publishEntry`. */
export async function simulateCutoff(action: ActionCode, month: string) {
  const user = await requireUser();
  const state = await cutoffState(action, month);
  const engine = engines[action];
  const context = { month, closingDate: lastDay(month), vat: state.vat };
  const computed = engine.compute(state.rows, context);
  const validation = engine.validate(computed, context);
  const journal = engine.buildJournal(computed, context, validation);
  const balance = checkBalance(journal.lines);
  if (!journal.exportAllowed || !balance.balanced || !journal.lines.length)
    throw new Error("Corrigez les contrôles avant la simulation.");
  await (await getDb()).insert(auditLog).values({
    actor: user.email,
    module: "cutoff",
    action: "simulation",
    entity: action,
    entityId: month,
    after: { revision: state.revision, balance, lines: journal.lines },
  });
  return {
    message: `Simulation : ${journal.lines.length} lignes équilibrées. Aucune écriture envoyée à Pennylane.`,
    balance,
  };
}

// ------------------------------------------------------------------ écriture Pennylane (PCA, FAE)

/** Contrôle des écritures existantes pour la clôture (lecture seule). */
export async function checkEntryAction(type: "PCA" | "FAE", month: string): Promise<EntryCheck> {
  await requireUser();
  entrySchema.parse(type);
  monthSchema.parse(month);
  const { client, error } = pennylane();
  return checkEntry(await getDb(), client, error, { type, month });
}

export type EntryPreparation =
  | { status: "blocked"; check: EntryCheck }
  | {
      status: "ready";
      check: EntryCheck;
      preview: EntryPreview;
      writesEnabled: boolean;
      guardReason: string | null;
    };

/** Génère l'écriture du brouillon enregistré, après contrôle d'existence. Aucune écriture distante. */
export async function prepareEntryAction(type: "PCA" | "FAE", month: string): Promise<EntryPreparation> {
  await requireUser();
  entrySchema.parse(type);
  monthSchema.parse(month);
  const db = await getDb();
  const { client, error } = pennylane();
  const check = await checkEntry(db, client, error, { type, month });
  if (check.blocked) return { status: "blocked", check };
  const draft = await loadDraft(db, type, month);
  const { vat } = await vatFor(db, type);
  const run = runDraft(type, month, draft, vat);
  const { preview } = await prepareEntry(client, run, { type, month });
  const guard = client ? writeGuard(client) : { writesEnabled: false, reason: error };
  return { status: "ready", check, preview, writesEnabled: guard.writesEnabled, guardReason: guard.reason };
}

/**
 * Publie l'écriture. Simulation (charge utile exacte, rien d'envoyé) tant que les
 * garde-fous Pennylane interdisent l'écriture ; sinon une étape de publication
 * bornée, à rappeler jusqu'à `published`.
 */
export async function publishEntryAction(
  type: "PCA" | "FAE",
  month: string,
  confirmed: boolean,
): Promise<PublishOutcome> {
  const user = await requireUser();
  entrySchema.parse(type);
  monthSchema.parse(month);
  const db = await getDb();
  const { client, error } = pennylane();
  const check = await checkEntry(db, client, error, { type, month });
  if (check.blocked || !client) {
    if (!client && !check.blocked) throw new Error(error ?? "Pennylane indisponible.");
    return { status: "blocked", check };
  }
  const registry = dbPublicationRegistry(db);
  const guard = writeGuard(client);
  const company = await client.getCurrentCompany();
  const scope = publicationScope(client.config.baseUrl, company.id, type, lastDay(month));
  const record = await registry.get(scope);
  let prepared: PreparedPublication | null = null;
  let preview: EntryPreview | null = null;
  if (record?.status === "created" && record.prepared) {
    // Reprise : on republie la préparation enregistrée à la création, jamais un nouveau calcul.
    if (!guard.writesEnabled) throw new Error(guard.reason ?? "Écriture désactivée.");
    prepared = record.prepared as PreparedPublication;
  } else {
    const draft = await loadDraft(db, type, month);
    const { vat } = await vatFor(db, type);
    const run = runDraft(type, month, draft, vat);
    ({ preview, prepared } = await prepareEntry(client, run, { type, month }));
  }
  if (!guard.writesEnabled && preview) {
    await db.insert(auditLog).values({
      actor: user.email,
      module: "cutoff",
      action: "simulation",
      entity: type,
      entityId: month,
      after: {
        revision: preview.revision,
        reason: guard.reason,
        preview: preview.preview,
        payload: preview.payload,
      },
    });
    return { status: "dry_run", reason: guard.reason ?? "Écriture désactivée.", preview };
  }
  if (!confirmed) throw new Error(`Confirmez explicitement la publication ${type}.`);
  if (!prepared) throw new Error(preview?.payloadError ?? "Préparation Pennylane impossible.");
  const result = await publishStep({
    client,
    registry,
    prepared,
    approved: true,
    actor: user.email,
    baseUrl: client.config.baseUrl,
    limits: { maxRequests: 40, maxSeconds: 40 },
    assertWritable: () => validatePennylaneConfig(client.config, true),
  });
  await db.insert(auditLog).values({
    actor: user.email,
    module: "cutoff",
    action: `publication.${result.status}`,
    entity: type,
    entityId: month,
    after: { remoteId: result.remoteId, progress: result.progress },
  });
  return { status: result.status, remoteId: result.remoteId, progress: result.progress };
}

// ------------------------------------------------------------------ FAE : grand livre

export type FaeLedgerStart = {
  /** FAE précédente trouvée (mois AAAA-MM), null si aucune. */
  previousMonth: string | null;
  previousDate: string | null;
  probed: number;
  requests: number;
};

/** Dernière FAE du grand livre avant le mois de clôture (fin de mois la plus récente). */
export async function detectPreviousFaeAction(month: string): Promise<FaeLedgerStart> {
  await requireUser();
  monthSchema.parse(month);
  const { client, error } = pennylane();
  if (!client) throw new Error(error);
  const found = await detectPreviousFae(client, month);
  return {
    previousMonth: found.month,
    previousDate: found.date,
    probed: found.probed,
    requests: found.requests,
  };
}

export type FaeLedgerLoad = {
  month: string;
  date: string;
  rows: Row[];
  issues: string[];
  lines: number;
  totals: { ht: string; vat: string; ttc: string };
  requests: number;
};

/** Charge les lignes FAE d'un mois du grand livre comme grille de départ (à ajuster ensuite). */
export async function loadFaeFromLedgerAction(sourceMonth: string): Promise<FaeLedgerLoad> {
  await requireUser();
  monthSchema.parse(sourceMonth);
  const { client, error } = pennylane();
  if (!client) throw new Error(error);
  const date = lastDay(sourceMonth);
  const { lines, requests } = await loadFaeLedgerLines(client, date);
  const { rows, issues } = faeRowsFromLedger(lines);
  const sum = (account: string, side: "credit" | "debit") =>
    lines
      .filter((line) => line.account === account)
      .reduce((total, line) => total.plus(line[side]), new D(0))
      .toFixed(2);
  return {
    month: sourceMonth,
    date,
    rows,
    issues,
    lines: lines.length,
    totals: { ht: sum("706", "credit"), vat: sum("44587", "credit"), ttc: sum("4181", "debit") },
    requests,
  };
}

// ------------------------------------------------------------------ FAE : validation → Power BI

export type FaeValidationResult = {
  validationId: string;
  inserted: number;
  superseded: number;
};

/**
 * Valide la FAE du mois : écrit les accruals dans `fae_accrual` (lus par Power BI),
 * remplace la validation précédente du même mois. Exige un brouillon enregistré
 * (même révision), sans contrôle bloquant.
 */
export async function validateFaeAction(month: string, revision: number): Promise<FaeValidationResult> {
  const user = await requireUser();
  monthSchema.parse(month);
  z.number().int().nonnegative().parse(revision);
  const db = await getDb();
  const draft = await loadDraft(db, "FAE", month);
  if (draft.revision !== revision || revision === 0) {
    throw new Error("Enregistrez le brouillon FAE avant de le valider.");
  }
  const facts = await loadFactRevenue(db);
  const run = runDraft("FAE", month, draft, buildVatReferential(facts.lines));
  if (run.validation.hasBlocking)
    throw new Error("Corrigez les contrôles bloquants avant de valider la FAE.");
  const rows = buildAccrualRows({
    month,
    closingDate: lastDay(month),
    computed: run.computed,
    statuses: run.validation.statuses,
    facts: facts.lines,
  });
  if (!rows.length) throw new Error("Aucune ligne FAE retenue : rien à valider.");
  return replaceFaeAccruals(db, { month, validatedBy: user.email, draftRevision: draft.revision, rows });
}
