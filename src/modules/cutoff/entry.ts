import { and, eq } from "drizzle-orm";
import { type IsoMonth, lastDay } from "@/lib/core/dates";
import type { Db } from "@/lib/db";
import { cutoffDraft } from "@/lib/db/schema";
import { type PennylaneClient, validatePennylaneConfig } from "@/lib/integrations/pennylane/client";
import {
  type ExistingEntry,
  findExistingEntries,
  type LedgerType,
} from "@/lib/integrations/pennylane/cutoff-ledger";
import {
  dbPublicationRegistry,
  type PublicationRecord,
  publicationScope,
} from "@/lib/integrations/pennylane/cutoff-publication-registry";
import {
  EXPECTED_JOURNAL_CODE,
  fetchReferences,
  type LedgerEntryPayload,
  type PayloadPreview,
  type PreparedPublication,
  planPublication,
  previewPayload,
  publishStep,
  suggestAccountIds,
} from "@/lib/integrations/pennylane/cutoff-publishing";
import type { BatchProgress } from "@/lib/integrations/pennylane/cutoff-types";
import { checkBalance } from "./core/journal";
import type { Balance, JournalResult, Row, ValidationResult } from "./core/types";
import type { VatReferential } from "./core/vat";
import { engines } from "./engines";

/**
 * Génération et publication de l'écriture PCA / FAE dans Pennylane.
 *
 * Tout est recalculé côté serveur depuis le brouillon enregistré : le navigateur
 * n'envoie jamais de lignes comptables. Ordre : contrôle d'existence (bloquant,
 * Pennylane puis registre d'idempotence) → préparation (charge utile exacte) →
 * publication (garde-fous `validatePennylaneConfig`, simulation par défaut).
 */

export const ENTRY_TYPES = ["PCA", "FAE"] as const;
export type EntryType = LedgerType;

export type RegistryInfo = {
  scope: string;
  status: PublicationRecord["status"];
  remoteId: string | null;
  actor: string;
};

export type EntryCheck = {
  type: EntryType;
  month: IsoMonth;
  closingDate: string;
  existing: ExistingEntry[];
  registry: RegistryInfo | null;
  /** Faux si le contrôle Pennylane n'a pas pu être fait. */
  verified: boolean;
  /** Message d'erreur du contrôle (Pennylane non configuré, indisponible…). */
  error: string | null;
  blocked: boolean;
  /** Une publication interrompue peut être reprise sans nouvelle création. */
  resumable: boolean;
  messages: string[];
  /** Motifs de blocage codés (l'interface les traduit ; `messages` reste le texte français). */
  blockers: EntryBlocker[];
  requests: number;
};

export type EntryBlocker =
  | { code: "published"; params: { type: EntryType; id: string; actor: string } }
  | { code: "uncertain"; params: Record<string, never> }
  | { code: "existing"; params: { type: EntryType; count: number } }
  | { code: "unverifiable"; params: Record<string, never> };

/** Règle de blocage (pure) : écriture existante, publication enregistrée ou contrôle impossible. */
export function entryBlockers(input: {
  type: EntryType;
  existing: ExistingEntry[];
  registry: RegistryInfo | null;
  verified: boolean;
}): { blocked: boolean; resumable: boolean; messages: string[]; blockers: EntryBlocker[] } {
  const messages: string[] = [];
  const blockers: EntryBlocker[] = [];
  const resumable = input.registry?.status === "created";
  if (input.registry?.status === "complete") {
    messages.push(
      `Une publication ${input.type} est déjà enregistrée pour cette clôture (écriture Pennylane ${input.registry.remoteId ?? "?"}, par ${input.registry.actor}). Republication interdite.`,
    );
    blockers.push({
      code: "published",
      params: { type: input.type, id: input.registry.remoteId ?? "?", actor: input.registry.actor },
    });
  } else if (input.registry?.status === "pending") {
    messages.push(
      "Le résultat d'un précédent envoi est incertain. Vérifiez Pennylane avant toute nouvelle création.",
    );
    blockers.push({ code: "uncertain", params: {} });
  }
  if (input.existing.length > 0 && !resumable) {
    messages.push(
      `${input.existing.length === 1 ? `Une écriture ${input.type} existe` : `${input.existing.length} écritures ${input.type} existent`} déjà dans Pennylane à cette clôture : génération et publication bloquées.`,
    );
    blockers.push({ code: "existing", params: { type: input.type, count: input.existing.length } });
  }
  if (!input.verified && !input.registry) {
    messages.push("Le contrôle des écritures existantes dans Pennylane est impossible : génération bloquée.");
    blockers.push({ code: "unverifiable", params: {} });
  }
  return { blocked: !resumable && messages.length > 0, resumable, messages, blockers };
}

function registryInfo(record: PublicationRecord | null): RegistryInfo | null {
  return record
    ? { scope: record.scope, status: record.status, remoteId: record.remoteId, actor: record.actor }
    : null;
}

export async function checkEntry(
  db: Db,
  client: PennylaneClient | null,
  clientError: string | null,
  input: { type: EntryType; month: IsoMonth },
): Promise<EntryCheck> {
  const closingDate = lastDay(input.month);
  const base = { type: input.type, month: input.month, closingDate };
  let existing: ExistingEntry[] = [];
  let requests = 0;
  let verified = false;
  let error = clientError;
  let record: PublicationRecord | null = null;
  if (client) {
    try {
      const company = await client.getCurrentCompany();
      requests += 1;
      record = await dbPublicationRegistry(db).get(
        publicationScope(client.config.baseUrl, company.id, input.type, closingDate),
      );
      const found = await findExistingEntries(client, {
        type: input.type,
        closingDate,
        companyId: company.id,
      });
      existing = found.entries;
      requests += found.requests;
      verified = true;
    } catch (caught) {
      error = caught instanceof Error ? caught.message : "Contrôle Pennylane impossible.";
    }
  }
  const registry = registryInfo(record);
  const verdict = entryBlockers({ type: input.type, existing, registry, verified });
  const messages = [...verdict.messages];
  if (error) messages.push(error);
  return { ...base, existing, registry, verified, error, requests, ...verdict, messages };
}

export type EntryGuardMode = {
  /** Vrai si Pennylane accepte des écritures (hors lecture seule, simulation, production non autorisée). */
  writesEnabled: boolean;
  /** Motif du blocage d'écriture, affiché quand la publication est simulée. */
  reason: string | null;
};

export function writeGuard(client: PennylaneClient): EntryGuardMode {
  try {
    validatePennylaneConfig(client.config, true);
    return { writesEnabled: true, reason: null };
  } catch (error) {
    return { writesEnabled: false, reason: error instanceof Error ? error.message : "Écriture refusée." };
  }
}

type DraftRun = {
  revision: number;
  computed: Row[];
  validation: ValidationResult;
  journal: JournalResult;
  balance: Balance;
};

export async function loadDraft(
  db: Db,
  type: EntryType,
  month: IsoMonth,
): Promise<{ rows: Row[]; revision: number }> {
  const [draft] = await db
    .select()
    .from(cutoffDraft)
    .where(and(eq(cutoffDraft.action, type), eq(cutoffDraft.month, month)));
  return {
    rows: (draft?.payload as { rows: Row[] } | undefined)?.rows ?? [],
    revision: draft?.revision ?? 0,
  };
}

/** Calcule, valide et journalise le brouillon enregistré (PCA : sans TVA ; FAE : référentiel Fact_Revenue). */
export function runDraft(
  type: EntryType,
  month: IsoMonth,
  draft: { rows: Row[]; revision: number },
  vat?: VatReferential,
): DraftRun {
  const engine = engines[type];
  const context = { month, closingDate: lastDay(month), vat };
  const computed = engine.compute(draft.rows, context);
  const validation = engine.validate(computed, context);
  const journal = engine.buildJournal(computed, context, validation);
  return { revision: draft.revision, computed, validation, journal, balance: checkBalance(journal.lines) };
}

export type EntryPreview = {
  type: EntryType;
  month: IsoMonth;
  closingDate: string;
  revision: number;
  /** Aperçu lisible (numéros de compte, libellés de catégorie). */
  preview: PayloadPreview;
  /** Charge utile exacte envoyée à Pennylane (identifiants), null si le référentiel n'a pas pu être lu. */
  payload: LedgerEntryPayload | null;
  analytics: (number | null)[] | null;
  payloadError: string | null;
  balance: Balance;
  warnings: string[];
};

/** Prépare l'écriture : contrôles du brouillon, aperçu, puis plan résolu avec les référentiels Pennylane. */
export async function prepareEntry(
  client: PennylaneClient | null,
  run: DraftRun,
  input: { type: EntryType; month: IsoMonth },
): Promise<{ preview: EntryPreview; prepared: PreparedPublication | null }> {
  const closingDate = lastDay(input.month);
  if (run.validation.hasBlocking || !run.journal.exportAllowed) {
    throw new Error("Corrigez les contrôles bloquants avant de générer l'écriture.");
  }
  if (!run.journal.lines.length)
    throw new Error("Aucune ligne à écrire : le brouillon ne produit aucune écriture.");
  if (!run.balance.balanced) throw new Error("L'écriture est déséquilibrée : génération impossible.");
  const preview = previewPayload({ lines: run.journal.lines, closingDate, cutoffType: input.type });
  let prepared: PreparedPublication | null = null;
  let payloadError: string | null = null;
  if (client) {
    try {
      const refs = await fetchReferences(client);
      const { resolved, choices } = suggestAccountIds(run.journal.lines, refs);
      const unresolved = Object.keys(choices);
      if (unresolved.length) {
        throw new Error(
          `Compte(s) ${unresolved.join(", ")} absent(s) ou ambigu(s) dans le plan comptable Pennylane.`,
        );
      }
      const code = EXPECTED_JOURNAL_CODE[input.type];
      const journals = refs.journals.filter((journal) => journal.code === code);
      if (journals.length !== 1) throw new Error(`Journal ${code} introuvable ou ambigu dans Pennylane.`);
      prepared = planPublication({
        lines: run.journal.lines,
        closingDate,
        refs,
        journalId: journals[0].id,
        accountIds: resolved,
        cutoffType: input.type,
      });
    } catch (error) {
      payloadError = error instanceof Error ? error.message : "Préparation Pennylane impossible.";
    }
  } else {
    payloadError = "Pennylane n'est pas configuré : charge utile à identifiants indisponible.";
  }
  return {
    prepared,
    preview: {
      type: input.type,
      month: input.month,
      closingDate,
      revision: run.revision,
      preview,
      payload: prepared?.payload ?? null,
      analytics: prepared?.analytics ?? null,
      payloadError,
      balance: run.balance,
      warnings: [
        ...preview.warnings,
        ...(prepared?.warnings ?? []).filter((w) => !preview.warnings.includes(w)),
      ],
    },
  };
}

export type PublishOutcome =
  | { status: "blocked"; check: EntryCheck }
  | { status: "dry_run"; reason: string; preview: EntryPreview }
  | {
      status: "in_progress" | "published" | "already_published";
      remoteId: string | null;
      progress: BatchProgress;
    };

export { publishStep };
