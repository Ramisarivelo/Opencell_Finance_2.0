"use server";
import { and, desc, eq, sql } from "drizzle-orm";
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
import { requireEditor, requireUser } from "@/lib/server/session";
import { loadReferentialVat } from "@/modules/clients/server/repository";
import {
  type ActiveFaeValidation,
  accrualInsertRows,
  activeFaeAccruals,
  activeFaeValidation,
  buildPowerBiAccruals,
  type PowerBiAccrual,
  paymentDelaysFor,
  replaceFaeAccruals,
} from "./accruals";
import { checkBalance } from "./core/journal";
import type { ActionCode, Row } from "./core/types";
import { buildVatReferential, withReferentialVat } from "./core/vat";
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
import { type AccrualOverride, defaultInvoiceDate } from "./fae/accrual-dates";
import { accrualGenerationInput, accrualLinesInput } from "./fae/accrual-input";
import { rowsFromAccruals } from "./fae/neon-rows";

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
  // Factures d'abord ; la base clients ne comble que les clients sans facture (nouveaux clients).
  const vat = withReferentialVat(buildVatReferential(facts.lines), await loadReferentialVat(db));
  return { vat, snapshot: facts.snapshot, lines: facts.lines };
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

export type ClosingSummary = { month: string; lines: number; updatedAt: string; updatedBy: string };

/**
 * Clôtures qui ont des lignes enregistrées, de la plus récente à la plus ancienne, par type.
 * Sert à ouvrir la page directement sur la dernière clôture et à reprendre la précédente.
 */
export async function cutoffClosingsAction(): Promise<Record<ActionCode, ClosingSummary[]>> {
  await requireUser();
  const db = await getDb();
  const drafts = await db
    .select({
      action: cutoffDraft.action,
      month: cutoffDraft.month,
      updatedAt: cutoffDraft.updatedAt,
      updatedBy: cutoffDraft.updatedBy,
      lines: sql<number>`coalesce(jsonb_array_length(${cutoffDraft.payload} -> 'rows'), 0)`,
    })
    .from(cutoffDraft)
    .orderBy(desc(cutoffDraft.month));
  const result: Record<ActionCode, ClosingSummary[]> = { PCA: [], FAE: [], AAE: [] };
  for (const draft of drafts) {
    const lines = Number(draft.lines);
    if (!(draft.action in result) || lines === 0) continue;
    result[draft.action as ActionCode].push({
      month: draft.month,
      lines,
      updatedAt: draft.updatedAt.toISOString(),
      updatedBy: draft.updatedBy,
    });
  }
  return result;
}

/**
 * Premier démarrage : aucune FAE enregistrée. Reprend la dernière FAE du grand livre Pennylane
 * (au plus tard le mois précédent) et l'enregistre comme brouillon de sa clôture.
 */
export async function seedFaeFromLedgerAction(): Promise<{ month: string; lines: number } | null> {
  await requireEditor();
  const { client, error } = pennylane();
  if (!client) throw new Error(error ?? "Pennylane indisponible.");
  const found = await detectPreviousFae(client, new Date().toISOString().slice(0, 7));
  if (!found.month) return null;
  const { lines } = await loadFaeLedgerLines(client, lastDay(found.month));
  const { rows } = faeRowsFromLedger(lines);
  if (!rows.length) return null;
  await saveCutoff("FAE", found.month, 0, rows);
  return { month: found.month, lines: rows.length };
}

export async function saveCutoff(action: ActionCode, month: string, revision: number, rows: Row[]) {
  const user = await requireEditor();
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
  const user = await requireEditor();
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
  // Le message affiché est composé côté interface, dans la langue choisie.
  return { lines: journal.lines.length, balance };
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
  const user = await requireEditor();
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

// ------------------------------------------------------------------ FAE : accruals Pennylane → Power BI

export type FaeAccrualsProposal = {
  month: string;
  closingDate: string;
  /** Date de facturation par défaut : fin du mois suivant la clôture. */
  defaultInvoiceDate: string;
  accruals: PowerBiAccrual[];
  issues: string[];
  requests: number;
  /** Nombre de clients avec au moins un paiement admissible et médiane globale arrondie au jour. */
  delays: { customers: number; globalDays: number | null };
  snapshot: Awaited<ReturnType<typeof loadFactRevenue>>["snapshot"];
};

/**
 * Accruals Pennylane de la clôture (lignes FAE du grand livre à la fin du mois), enrichis pour Power BI.
 * Lecture seule et indépendant du brouillon, de l'écriture FAE et de son éventuelle existence dans Pennylane.
 */
async function faeAccrualsFromPennylane(
  month: string,
  options: { invoiceDate?: string | null; overrides?: Record<string, AccrualOverride> },
): Promise<FaeAccrualsProposal> {
  const { client, error } = pennylane();
  if (!client) throw new Error(error ?? "Pennylane indisponible.");
  const closingDate = lastDay(month);
  const { lines, requests } = await loadFaeLedgerLines(client, closingDate);
  const { rows, issues } = faeRowsFromLedger(lines);
  const db = await getDb();
  const facts = await loadFactRevenue(db);
  const accruals = buildPowerBiAccruals({
    month,
    rows,
    facts: facts.lines,
    referentialVat: await loadReferentialVat(db),
    invoiceDate: options.invoiceDate,
    overrides: options.overrides,
  });
  const delays = paymentDelaysFor(facts.lines);
  return {
    month,
    closingDate,
    defaultInvoiceDate: defaultInvoiceDate(month),
    accruals,
    issues,
    requests,
    delays: { customers: delays.customers, globalDays: delays.globalDays },
    snapshot: facts.snapshot,
  };
}

/** Lit les accruals Pennylane de la clôture et propose les dates de facturation et de paiement prévues. */
export async function loadFaeAccrualsAction(month: string): Promise<FaeAccrualsProposal> {
  await requireUser();
  monthSchema.parse(month);
  return faeAccrualsFromPennylane(month, {});
}

export type FaeValidationResult = {
  validationId: string;
  inserted: number;
  superseded: number;
  /** Génération désormais active pour le mois. */
  current: ActiveFaeValidation | null;
};

/**
 * Génère la base Power BI (table `fae_accrual`) de la clôture depuis les accruals Pennylane, avec les dates
 * de facturation et de paiement prévues choisies. Relit Pennylane côté serveur : le navigateur n'envoie que
 * les dates. Remplace la génération précédente du même mois (conservée en historique).
 */
export async function generateFaeAccrualsAction(
  month: string,
  input: { invoiceDate: string; overrides: Record<string, AccrualOverride> },
): Promise<FaeValidationResult> {
  const user = await requireEditor();
  monthSchema.parse(month);
  const parsed = accrualGenerationInput.parse(input);
  const proposal = await faeAccrualsFromPennylane(month, parsed);
  if (!proposal.accruals.length)
    throw new Error("Aucun accrual FAE dans Pennylane à cette clôture : rien à générer.");
  const db = await getDb();
  const result = await replaceFaeAccruals(db, {
    month,
    validatedBy: user.email,
    draftRevision: 0,
    rows: accrualInsertRows(month, proposal.accruals),
  });
  return { ...result, current: await activeFaeValidation(db, month) };
}

/** Accruals de la génération active du mois, pour les modifier sans relire Pennylane. */
export async function loadActiveFaeAccrualsAction(month: string): Promise<PowerBiAccrual[]> {
  await requireUser();
  monthSchema.parse(month);
  return activeFaeAccruals(await getDb(), month);
}

export type FaeNeonLoad = { rows: Row[]; validation: ActiveFaeValidation | null };

/**
 * FAE déjà enregistrées dans Neon pour la clôture (génération active de `fae_accrual`), sous forme de
 * grille FAE : à consulter ou à modifier à la place des lignes lues dans Pennylane.
 */
export async function loadFaeFromNeonAction(month: string): Promise<FaeNeonLoad> {
  await requireUser();
  monthSchema.parse(month);
  const db = await getDb();
  const [accruals, validation] = await Promise.all([
    activeFaeAccruals(db, month),
    activeFaeValidation(db, month),
  ]);
  return { rows: rowsFromAccruals(accruals), validation };
}

/**
 * Enregistre les accruals tels qu'édités (toute colonne modifiable, lignes ajoutées ou retirées) comme
 * nouvelle génération active du mois, lue par Power BI. L'ancienne génération est conservée en historique.
 */
export async function saveFaeAccrualsAction(month: string, lines: unknown): Promise<FaeValidationResult> {
  const user = await requireEditor();
  monthSchema.parse(month);
  const accruals = accrualLinesInput.parse(lines);
  const db = await getDb();
  const result = await replaceFaeAccruals(db, {
    month,
    validatedBy: user.email,
    draftRevision: 0,
    rows: accrualInsertRows(month, accruals),
  });
  return { ...result, current: await activeFaeValidation(db, month) };
}
