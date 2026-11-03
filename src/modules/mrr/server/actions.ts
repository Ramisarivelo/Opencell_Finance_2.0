"use server";

import { desc } from "drizzle-orm";
import { z } from "zod";
import { hasRole } from "@/lib/core/roles";
import { norm } from "@/lib/core/text";
import { getDb } from "@/lib/db";
import { factForecastSnapshot, factRevenueSnapshot } from "@/lib/db/schema";
import type { DiscoveryRow } from "@/lib/integrations/powerbi/fact-forecast";
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";
import { requireEditor, requireUser } from "@/lib/server/session";
import { loadReferentialCatalog } from "@/modules/clients/server/repository";
import { alignActuals, defaultHorizon, deriveActuals } from "../engine/actuals";
import { ClosingChangeError, planClosingChange } from "../engine/closing";
import { versionToContent } from "../engine/content";
import { type EditMeta, type EditRequest, editSummary, inversePatch, planEdit } from "../engine/edit";
import { DEFAULT_SCENARIOS, type MrrContent, type MrrPatch } from "../engine/model";
import { EMPTY_PS_CATALOG, mergePsCatalog, type PsCatalog } from "../engine/ps-catalog";
import type { PsGridRequest } from "../engine/ps-grid";
import type { ReconciliationReport } from "../engine/reconcile";
import { capNotices, maxTotalMrr, sanityNotices, sanityWarnings } from "../engine/sanity";
import { MOVEMENT_TYPES, type MovementType } from "../engine/schema";
import { mrrT } from "../i18n";
import { alignmentNotices, createMrrFromFacts, createMrrFromImport } from "./create";
import { currentLang } from "./lang";
import {
  applyPatch,
  archiveVersion,
  createMrr,
  discardDraft,
  duplicateVersion,
  extendHorizon,
  listChanges,
  listVersions,
  loadNegativeAcks,
  loadVersion,
  type MovementHistoryFilter,
  movementHistory,
  removeLastHorizonYear,
  renameVersion,
  replaceDraftContent,
  setNegativeAcks,
  validateVersion,
} from "./repository";
import { applyPsGrid, applyScopedEdit, type ScopeSkip } from "./scoped";

const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const amount = z.string().regex(/^-?\d{1,14}(\.\d{1,2})?$/);
const text = z.string().trim().min(1).max(300);
const optionalText = z.string().trim().max(300).nullable().optional();
const vat = z.enum(["0", "20"]).nullable();
const frequency = z.enum(["Monthly", "Quarterly", "Semi-annual", "Annual"]);
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable()
  .optional();
const attributes = z.object({
  client: text,
  projectCode: text,
  projectName: optionalText,
  product: text,
  startDate: isoDate,
  frequency,
  vatPercent: vat,
});
const editBase = {
  lineId: z.uuid().nullable(),
  newLine: attributes.optional(),
  month,
  scope: z.enum(["future", "month", "period"]),
  endMonth: month.nullable().optional(),
};
const editSchema = z.discriminatedUnion("kind", [
  z.object({
    ...editBase,
    kind: z.literal("movement"),
    action: z.enum(["add", "modify", "cancel", "shift"]),
    type: z.enum(MOVEMENT_TYPES),
    amount: amount.nullable().optional(),
    toMonth: month.nullable().optional(),
  }),
  z.object({ ...editBase, kind: z.literal("level"), value: amount }),
  z.object({ kind: z.literal("attributes"), lineId: z.uuid(), update: attributes.partial() }),
  z.object({ kind: z.literal("delete-line"), lineId: z.uuid() }),
]);
const contentSchema = z.object({
  horizon: z.object({ start: month, end: month }),
  scenarios: z
    .array(z.object({ key: text, code: text, label: text }))
    .min(1)
    .max(30),
  lines: z
    .array(
      z.object({
        scenarioKey: text,
        client: text,
        projectCode: text,
        projectName: optionalText,
        product: text,
        startDate: isoDate,
        frequency,
        vatPercent: vat,
        origin: z.enum(["fact_revenue", "import", "manual"]),
        values: z.record(month, amount),
      }),
    )
    .max(20000),
  ps: z
    .array(
      z.object({
        scenarioKey: text,
        client: text,
        projectCode: text.nullable(),
        projectName: optionalText,
        product: text.nullable(),
        month,
        amount,
        vatPercent: vat,
        source: z.enum(["fact_revenue", "import", "manual"]),
        sourceSheet: z.string().nullable(),
        sourceCell: z.string().nullable(),
      }),
    )
    .max(20000),
});
const patchSchema = z.object({
  scenarios: z.never().optional(),
  lines: z
    .object({
      create: z
        .array(
          z.object({
            tempId: z.string(),
            scenarioId: z.uuid(),
            client: text,
            projectCode: text,
            projectName: optionalText,
            product: text,
            startDate: isoDate,
            frequency,
            vatPercent: vat,
          }),
        )
        .optional(),
      update: z
        .array(
          z.object({
            id: z.uuid(),
            client: text.optional(),
            projectCode: text.optional(),
            projectName: optionalText,
            product: text.optional(),
            startDate: isoDate,
            frequency: frequency.optional(),
            vatPercent: vat.optional(),
          }),
        )
        .optional(),
      delete: z.array(z.uuid()).optional(),
    })
    .optional(),
  values: z.array(z.object({ lineId: z.string(), month, amount })).optional(),
});

async function factsInfo(db: Awaited<ReturnType<typeof getDb>>) {
  const [snapshot] = await db
    .select({ fetchedAt: factRevenueSnapshot.fetchedAt, rowCount: factRevenueSnapshot.rowCount })
    .from(factRevenueSnapshot)
    .orderBy(desc(factRevenueSnapshot.fetchedAt))
    .limit(1);
  return snapshot
    ? { available: true, fetchedAt: snapshot.fetchedAt.toISOString(), rowCount: snapshot.rowCount }
    : { available: false, fetchedAt: null, rowCount: 0 };
}

/** Instantané des prévisions Power BI (lignes de Fact_Revenue hors Pennylane / Legacy). */
async function forecastInfo(db: Awaited<ReturnType<typeof getDb>>) {
  const [snapshot] = await db
    .select()
    .from(factForecastSnapshot)
    .orderBy(desc(factForecastSnapshot.fetchedAt))
    .limit(1);
  return snapshot
    ? {
        available: true as const,
        fetchedAt: snapshot.fetchedAt.toISOString(),
        rowCount: snapshot.rowCount,
        hasMrrColumn: snapshot.hasMrrColumn,
        discovery: ((snapshot.discovery ?? []) as DiscoveryRow[]).slice(0, 60),
        warnings: ((snapshot.warnings ?? []) as string[]).slice(0, 10),
      }
    : {
        available: false as const,
        fetchedAt: null,
        rowCount: 0,
        hasMrrColumn: false,
        discovery: [] as DiscoveryRow[],
        warnings: [] as string[],
      };
}

/** État de l'écran : liste des versions, version ouverte (si demandée) et journal de sa famille. */
export async function mrrState(versionId?: string | null) {
  const user = await requireUser();
  const db = await getDb();
  const versions = await listVersions(db);
  const id = versionId ? z.uuid().parse(versionId) : null;
  const data = id ? await loadVersion(db, id) : null;
  return {
    /** Le rôle de l'utilisateur permet-il de modifier ? (lecteur : consultation seule) */
    canEdit: hasRole(user.role, "editor"),
    versions,
    data,
    changes: data ? await listChanges(db, data.version.mrrId) : [],
    negativeAcks: data ? await loadNegativeAcks(db, data.version.id) : [],
    facts: await factsInfo(db),
    forecast: await forecastInfo(db),
  };
}
export type MrrState = Awaited<ReturnType<typeof mrrState>>;

export type CreateInput = {
  mode: "empty" | "facts" | "import" | "duplicate";
  closingMonth: string;
  label?: string;
  imported?: MrrContent;
  /** Import : synthèse du rapprochement avec les blocs du classeur (journalisée). */
  reconciliation?: ReconciliationSummary;
  sourceVersionId?: string;
};

const reconciliationSchema = z
  .object({
    comparedMonths: z.number(),
    matchingMonths: z.number(),
    closingMismatches: z.number(),
    differenceCount: z.number(),
    categories: z.array(z.object({ category: z.string(), count: z.number(), amount: z.string() })).max(20),
  })
  .optional();
export type ReconciliationSummary = NonNullable<z.infer<typeof reconciliationSchema>>;

/** Crée une version brouillon : vide, depuis Power BI, depuis un classeur, ou copie d'une version. */
export async function createMrrVersion(input: CreateInput) {
  const user = await requireEditor();
  const lang = await currentLang();
  const db = await getDb();
  const label = z.string().trim().max(120).optional().parse(input.label);
  if (input.mode === "duplicate") {
    const copy = await duplicateVersion(db, {
      lang,
      versionId: z.uuid().parse(input.sourceVersionId),
      actor: user.email,
      label,
    });
    return mrrState(copy.versionId);
  }
  const closingMonth = month.parse(input.closingMonth);
  const imported = input.mode === "import" ? contentSchema.parse(input.imported) : null;
  const horizon = imported ? imported.horizon : defaultHorizon(closingMonth);
  if (
    horizon.start >= closingMonth ||
    horizon.end < closingMonth ||
    Number(horizon.end.slice(0, 4)) - Number(horizon.start.slice(0, 4)) > 10
  ) {
    throw new Error(mrrT(lang)("actions.horizonInvalid"));
  }
  let versionId: string;
  let notices: string[] = [];
  if (input.mode === "empty") {
    const created = await createMrr(db, {
      lang,
      closingMonth,
      content: { horizon, scenarios: DEFAULT_SCENARIOS, lines: [], ps: [] },
      origin: "empty",
      actualsSource: "none",
      actor: user.email,
      summary: "MRR vide créé",
      msg: { code: "mrr.createEmpty" },
      label,
    });
    versionId = created.versionId;
  } else if (input.mode === "facts") {
    const created = await createMrrFromFacts(db, {
      lang,
      closingMonth,
      label,
      actor: user.email,
    });
    versionId = created.versionId;
    notices = created.warnings;
  } else {
    const created = await createMrrFromImport(db, {
      lang,
      content: imported as MrrContent,
      closingMonth,
      label,
      actor: user.email,
      summary: "Import du classeur",
      reconciliation: reconciliationSchema.parse(input.reconciliation) as ReconciliationReport | undefined,
    });
    versionId = created.versionId;
    notices = created.warnings;
  }
  return { ...(await mrrState(versionId)), notices };
}

/** « Nouvelle version à partir de vN » (copie d'une version validée ou brouillon). */
export async function newMrrVersionFrom(versionId: string, label?: string) {
  const user = await requireEditor();
  const lang = await currentLang();
  const copy = await duplicateVersion(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    actor: user.email,
    label: z.string().trim().max(120).optional().parse(label),
  });
  return mrrState(copy.versionId);
}

export async function deleteMrrDraft(versionId: string, openVersionId?: string | null) {
  const user = await requireEditor();
  const lang = await currentLang();
  await discardDraft(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    actor: user.email,
  });
  const keep = openVersionId && openVersionId !== versionId ? openVersionId : null;
  return mrrState(keep);
}

export async function archiveMrrVersion(versionId: string) {
  const user = await requireEditor();
  const lang = await currentLang();
  await archiveVersion(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    actor: user.email,
  });
  return mrrState(null);
}

export async function renameMrrVersion(versionId: string, label: string, openVersionId?: string | null) {
  const user = await requireEditor();
  const lang = await currentLang();
  await renameVersion(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    label: z.string().trim().max(120).parse(label),
    actor: user.email,
  });
  return mrrState(openVersionId ?? null);
}

export type EditResult = {
  state: MrrState;
  /** Patch inverse pour « Annuler » (null si l'édition n'est pas réversible). */
  undo: { patch: MrrPatch; revision: number } | null;
  summary: string;
  /** Métadonnées de l'édition, renvoyées à `undoMrrEdit` pour tracer l'annulation dans l'historique. */
  meta: EditMeta;
};

export async function editMrr(
  versionId: string,
  revision: number,
  scenarioId: string,
  request: EditRequest,
): Promise<EditResult> {
  const user = await requireEditor();
  const lang = await currentLang();
  z.uuid().parse(versionId);
  z.uuid().parse(scenarioId);
  z.number().int().positive().parse(revision);
  const db = await getDb();
  const data = await loadVersion(db, versionId);
  const scenario = data?.scenarios.find((s) => s.id === scenarioId);
  if (!data || !scenario) throw new Error(mrrT(lang)("repo.err.scenarioNotFound"));
  if (data.version.status !== "DRAFT") throw new Error(mrrT(lang)("actions.frozenEdit"));
  const parsedRequest = editSchema.parse(request);
  const lines = data.lines.filter((l) => l.scenarioId === scenarioId);
  const plan = planEdit(
    { scenarioId, lines, horizon: data.horizon, closingMonth: data.closingMonth, lang },
    parsedRequest,
  );
  // Le journal garde un résumé français stable ; l'historique le rend dans la langue de chaque lecteur
  // à partir des métadonnées (`editSummary`).
  const result = await applyPatch(db, {
    lang,
    versionId,
    revision,
    patch: plan.patch,
    actor: user.email,
    kind: "mrr.edit",
    summary: editSummary(plan.meta, "fr"),
    meta: { ...plan.meta, scenarioCode: scenario.code },
  });
  const undo = inversePatch(lines, plan.patch, result.ids);
  return {
    state: await mrrState(result.versionId),
    undo: Object.keys(undo).length ? { patch: undo, revision: result.revision } : null,
    summary: plan.summary,
    meta: { ...plan.meta, scenarioCode: scenario.code },
  };
}

export type ScopedEditResult = {
  state: MrrState;
  undo: { patch: MrrPatch; revision: number } | null;
  /** Résumé du scénario de départ (ou du premier scénario modifié). */
  summary: string;
  /** Métadonnées pour l'annulation ; nul quand plusieurs scénarios ont été modifiés. */
  meta: EditMeta | null;
  applied: string[];
  skipped: ScopeSkip[];
};

/**
 * Applique la même modification à plusieurs scénarios d'un brouillon, en une seule transaction.
 * La demande est formulée sur une ligne du scénario `sourceScenarioId` ; elle est traduite vers la ligne
 * de même identité de chaque scénario cible (voir `scoped.ts`).
 */
export async function editMrrScenarios(
  versionId: string,
  revision: number,
  sourceScenarioId: string,
  targetScenarioIds: string[],
  request: EditRequest,
): Promise<ScopedEditResult> {
  const user = await requireEditor();
  z.uuid().parse(versionId);
  z.uuid().parse(sourceScenarioId);
  z.array(z.uuid()).min(1).max(30).parse(targetScenarioIds);
  z.number().int().positive().parse(revision);
  const outcome = await applyScopedEdit(await getDb(), {
    versionId,
    revision,
    sourceScenarioId,
    targetScenarioIds,
    request: editSchema.parse(request),
    actor: user.email,
    lang: await currentLang(),
  });
  const hasUndo = Object.keys(outcome.undoPatch).length > 0;
  return {
    state: await mrrState(outcome.versionId),
    undo: hasUndo ? { patch: outcome.undoPatch, revision: outcome.revision } : null,
    summary: outcome.summary,
    meta: outcome.meta,
    applied: outcome.applied,
    skipped: outcome.skipped,
  };
}

const psGridSchema = z.object({
  mode: z.enum(["save", "delete"]),
  original: z.object({ client: text, projectCode: text, product: text }).nullable(),
  identity: z.object({
    client: text,
    projectCode: text,
    projectName: optionalText.transform((value) => value || null),
    product: text,
    vatPercent: vat,
  }),
  cells: z.array(z.object({ month, amount: z.union([amount, z.literal("")]) })).max(240),
});

export type PsGridResult = { state: MrrState; applied: string[]; skipped: ScopeSkip[] };

/**
 * Enregistre ou supprime une ligne Professional Services (identité + montants mensuels) dans un ou
 * plusieurs scénarios du brouillon, en une transaction et une entrée de journal par scénario.
 */
export async function savePsGrid(
  versionId: string,
  revision: number,
  targetScenarioIds: string[],
  request: PsGridRequest,
): Promise<PsGridResult> {
  const user = await requireEditor();
  z.uuid().parse(versionId);
  z.array(z.uuid()).min(1).max(30).parse(targetScenarioIds);
  z.number().int().positive().parse(revision);
  const outcome = await applyPsGrid(await getDb(), {
    versionId,
    revision,
    targetScenarioIds,
    request: psGridSchema.parse(request) as PsGridRequest,
    actor: user.email,
    lang: await currentLang(),
  });
  return { state: await mrrState(outcome.versionId), applied: outcome.applied, skipped: outcome.skipped };
}

/** Annule une édition (patch inverse produit par `editMrr`) ; journalisé « Annulation ». */
const metaSchema = z.object({
  kind: z.enum(["movement", "level", "attributes", "delete-line", "undo"]),
  scenarioCode: z.string().max(60),
  identity: z.object({
    client: z.string().max(300),
    projectCode: z.string().max(300),
    projectName: z.string().max(300).nullable(),
    product: z.string().max(300),
  }),
  action: z.enum(["add", "modify", "cancel", "shift"]).optional(),
  month: month.optional(),
  toMonth: month.optional(),
  type: z.enum(MOVEMENT_TYPES).optional(),
  toType: z.enum(MOVEMENT_TYPES).optional(),
  scope: z.enum(["future", "month", "period"]).optional(),
  endMonth: month.nullable().optional(),
  before: z.string().nullable().optional(),
  after: z.string().nullable().optional(),
  undoOf: z.enum(["movement", "level", "attributes", "delete-line"]).optional(),
});

export async function undoMrrEdit(
  versionId: string,
  revision: number,
  patch: MrrPatch,
  summary: string,
  originalMeta?: EditMeta,
) {
  const user = await requireEditor();
  const lang = await currentLang();
  z.uuid().parse(versionId);
  z.number().int().positive().parse(revision);
  const parsed = patchSchema.parse(patch) as MrrPatch;
  const db = await getDb();
  // L'annulation apparaît dans l'historique du mouvement : avant / après inversés, nature d'origine conservée.
  const undoMeta = originalMeta
    ? (() => {
        const m = metaSchema.parse(originalMeta);
        return {
          ...m,
          kind: "undo" as const,
          undoOf: m.kind === "undo" ? m.undoOf : m.kind,
          before: m.after ?? null,
          after: m.before ?? null,
        };
      })()
    : null;
  const result = await applyPatch(db, {
    lang,
    versionId,
    revision,
    patch: parsed,
    actor: user.email,
    kind: "mrr.undo",
    summary: undoMeta ? editSummary(undoMeta, "fr") : `Annulation — ${summary}`,
    meta: undoMeta,
  });
  return mrrState(result.versionId);
}

const MANAGE_MSG = {
  "scenario-create": "manage.scenarioCreate",
  "scenario-rename": "manage.scenarioRename",
  "scenario-delete": "manage.scenarioDelete",
  "ps-save": "manage.psSave",
  "ps-delete": "manage.psDelete",
} as const;

export async function manageMrr(
  versionId: string,
  revision: number,
  input: {
    action: "scenario-create" | "scenario-rename" | "scenario-delete" | "ps-save" | "ps-delete";
    id?: string;
    code?: string;
    label?: string;
    copyFrom?: string;
    client?: string;
    projectCode?: string;
    projectName?: string | null;
    product?: string;
    month?: string;
    amount?: string;
    vatPercent?: "0" | "20" | null;
    scenarioId?: string;
  },
) {
  const user = await requireEditor();
  const lang = await currentLang();
  z.uuid().parse(versionId);
  z.number().int().positive().parse(revision);
  const patch: MrrPatch = {};
  switch (input.action) {
    case "scenario-create":
      patch.scenarios = {
        create: [
          {
            tempId: "new:scenario",
            code: text.parse(input.code),
            label: text.parse(input.label),
            copyFrom: input.copyFrom ? z.uuid().parse(input.copyFrom) : null,
          },
        ],
      };
      break;
    case "scenario-rename":
      patch.scenarios = {
        update: [
          { id: z.uuid().parse(input.id), code: text.parse(input.code), label: text.parse(input.label) },
        ],
      };
      break;
    case "scenario-delete":
      patch.scenarios = { delete: [z.uuid().parse(input.id)] };
      break;
    case "ps-delete":
      patch.ps = { delete: [z.uuid().parse(input.id)] };
      break;
    case "ps-save": {
      const row = {
        client: text.parse(input.client),
        projectCode: text.parse(input.projectCode),
        projectName: optionalText.parse(input.projectName) ?? null,
        product: text.parse(input.product),
        month: month.parse(input.month),
        amount: amount.parse(input.amount),
        vatPercent: vat.parse(input.vatPercent ?? null),
      };
      patch.ps = input.id
        ? { update: [{ ...row, id: z.uuid().parse(input.id) }] }
        : { create: [{ ...row, tempId: "new:ps", scenarioId: z.uuid().parse(input.scenarioId) }] };
      break;
    }
    default:
      throw new Error(mrrT(lang)("actions.unknownAction"));
  }
  const result = await applyPatch(await getDb(), {
    lang,
    versionId,
    revision,
    patch,
    actor: user.email,
    kind: input.action,
    summary: `${input.action} : ${input.label ?? input.client ?? input.id ?? ""}`,
    msg: {
      code: MANAGE_MSG[input.action],
      params: { label: input.label ?? input.client ?? input.id ?? "" },
    },
  });
  return mrrState(result.versionId);
}

/**
 * Confirme (« c'est un avoir ») ou retire la confirmation de MRR négatifs d'un brouillon.
 * `cells` : clés d'identité des cellules (`NegativeItem.key`).
 */
export async function confirmNegativeMrr(
  versionId: string,
  cells: string[],
  confirm: boolean,
  note?: string | null,
) {
  const user = await requireEditor();
  const lang = await currentLang();
  await setNegativeAcks(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    cells: z.array(z.string().max(1500)).max(20000).parse(cells),
    confirm,
    note: z.string().trim().max(300).nullable().optional().parse(note),
    actor: user.email,
  });
  return mrrState(versionId);
}

export async function validateMrr(versionId: string, revision: number) {
  const user = await requireEditor();
  const lang = await currentLang();
  await validateVersion(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    revision: z.number().int().positive().parse(revision),
    actor: user.email,
  });
  return mrrState(versionId);
}

export async function refreshMrrActuals(versionId: string, revision: number) {
  const user = await requireEditor();
  const lang = await currentLang();
  const db = await getDb();
  const data = await loadVersion(db, z.uuid().parse(versionId));
  if (!data || data.version.status !== "DRAFT" || data.version.revision !== revision)
    throw new Error(mrrT(lang)("actions.reloadDraft"));
  const facts = await loadFactRevenueRows(db);
  if (!facts.snapshot) throw new Error(mrrT(lang)("actions.noSnapshot"));
  const actuals = deriveActuals(facts.lines, {
    closingMonth: data.closingMonth,
    fromMonth: data.horizon.start,
  });
  if (actuals.report.noMrrData) {
    throw new Error(mrrT(lang)("actions.noMrrColumn"));
  }
  const before = versionToContent(data);
  const aligned = alignActuals(before, actuals);
  const sanity = sanityWarnings(aligned.content, {
    referenceMax: maxTotalMrr(before),
    referenceLabel: mrrT(lang)("engine.create.refDraftBeforeRefresh"),
    lang,
  });
  const result = await replaceDraftContent(db, {
    lang,
    versionId: data.version.id,
    expectedRevision: revision,
    content: aligned.content,
    origin: data.version.origin,
    actualsSource: "fact_revenue",
    actor: user.email,
    kind: "actuals.refresh",
    summary: "Actualisation des mois réels",
    msg: { code: "actuals.refresh" },
    detail: { ...aligned.report, sanity },
  });
  return {
    ...(await mrrState(result.versionId)),
    notices: [...alignmentNotices(aligned.report, lang), ...capNotices(sanityNotices(sanity, lang), 8, lang)],
  };
}

/** Aperçu d'un changement de clôture : mois concernés et valeurs prévisionnelles qui seraient remplacées. */
export async function previewClosingChange(versionId: string, newClosing: string) {
  await requireUser();
  const lang = await currentLang();
  const db = await getDb();
  const data = await loadVersion(db, z.uuid().parse(versionId));
  if (!data) throw new Error(mrrT(lang)("repo.err.notFound"));
  if (data.version.status !== "DRAFT") throw new Error(mrrT(lang)("actions.onlyDraftClosing"));
  const target = month.parse(newClosing);
  try {
    const facts = target > data.closingMonth ? await loadFactRevenueRows(db) : null;
    const plan = planClosingChange(data, target, facts ? (facts.snapshot ? facts.lines : null) : null, lang);
    return {
      ok: true as const,
      from: plan.from,
      to: plan.to,
      direction: plan.direction,
      horizonEnd: plan.horizon.end,
      becomesActual: plan.becomesActual,
      becomesForecast: plan.becomesForecast,
      overwritten: plan.overwritten,
      overwrittenCount: plan.overwrittenCount,
      psReplaced: plan.psReplaced,
      addedLines: plan.addedLines,
    };
  } catch (e) {
    if (e instanceof ClosingChangeError) return { ok: false as const, message: e.message };
    throw e;
  }
}

/** Change la clôture d'un brouillon (journalisé) ; les nouveaux mois réels sont recalculés depuis Fact_Revenue. */
export async function changeMrrClosing(versionId: string, revision: number, newClosing: string) {
  const user = await requireEditor();
  const lang = await currentLang();
  const db = await getDb();
  const data = await loadVersion(db, z.uuid().parse(versionId));
  if (!data) throw new Error(mrrT(lang)("repo.err.notFound"));
  if (data.version.status !== "DRAFT") throw new Error(mrrT(lang)("actions.onlyDraftClosing"));
  const target = month.parse(newClosing);
  if (target === data.closingMonth) return mrrState(versionId);
  const facts = target > data.closingMonth ? await loadFactRevenueRows(db) : null;
  let plan: ReturnType<typeof planClosingChange>;
  try {
    plan = planClosingChange(data, target, facts?.snapshot ? facts.lines : null, lang);
  } catch (e) {
    if (e instanceof ClosingChangeError) throw new Error(e.message);
    throw e;
  }
  const result = await replaceDraftContent(db, {
    lang,
    versionId: data.version.id,
    expectedRevision: z.number().int().positive().parse(revision),
    content: plan.content,
    origin: data.version.origin,
    actualsSource: plan.direction === "later" ? "fact_revenue" : data.version.actualsSource,
    closingMonth: target,
    actor: user.email,
    kind: "version.closing",
    summary: `Clôture ${data.closingMonth} → ${target} (${
      plan.direction === "later"
        ? `${plan.becomesActual.length} mois deviennent réels, ${plan.overwrittenCount} valeur(s) prévisionnelle(s) remplacée(s) par les factures`
        : `${plan.becomesForecast.length} mois redeviennent prévisionnels`
    })`,
    msg:
      plan.direction === "later"
        ? {
            code: "version.closingLater",
            params: {
              from: data.closingMonth,
              to: target,
              months: plan.becomesActual.length,
              values: plan.overwrittenCount,
            },
          }
        : {
            code: "version.closingEarlier",
            params: { from: data.closingMonth, to: target, months: plan.becomesForecast.length },
          },
    detail: {
      from: data.closingMonth,
      to: target,
      becomesActual: plan.becomesActual,
      becomesForecast: plan.becomesForecast,
      overwritten: plan.overwritten,
      overwrittenCount: plan.overwrittenCount,
      psReplaced: plan.psReplaced,
    },
  });
  return mrrState(result.versionId);
}

/** Historique d'un mouvement (identité + mois + type) dans la famille de la version ouverte. */
export async function mrrMovementHistory(versionId: string, filter: MovementHistoryFilter) {
  await requireUser();
  const lang = await currentLang();
  const db = await getDb();
  const data = await loadVersion(db, z.uuid().parse(versionId));
  if (!data) throw new Error(mrrT(lang)("repo.err.notFound"));
  const parsed = z
    .object({
      scenarioCode: z.string().max(60).optional(),
      client: z.string().max(300).optional(),
      projectCode: z.string().max(300).optional(),
      product: z.string().max(300).optional(),
      month: month.optional(),
      type: z.enum(MOVEMENT_TYPES).optional(),
    })
    .parse(filter) as MovementHistoryFilter & { type?: MovementType };
  return movementHistory(db, data.version.mrrId, parsed);
}

export type CatalogItem = {
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  frequency: "Monthly" | "Quarterly" | "Semi-annual" | "Annual";
  vatPercent: "0" | "20" | null;
  /** Première facturation prévue du référentiel clients (préremplit la date de début), si connue. */
  startDate?: string | null;
};

/** Identités facturées connues de Fact_Revenue (client × projet × produit) pour la recherche d'une nouvelle ligne. */
export async function mrrCatalog(): Promise<CatalogItem[]> {
  await requireUser();
  const db = await getDb();
  const [facts, referential] = await Promise.all([loadFactRevenueRows(db), loadReferentialCatalog(db)]);
  const items: CatalogItem[] = facts.snapshot
    ? deriveActuals(facts.lines, { closingMonth: "2999-12", fromMonth: "1900-01" }).licensing.map((i) => ({
        client: i.client,
        projectCode: i.projectCode,
        projectName: i.projectName,
        product: i.product,
        frequency: i.frequency,
        vatPercent: i.vatPercent,
      }))
    : [];
  // Base clients : complète les lignes connues des factures (TVA, première facturation) et ajoute celles
  // des clients sans facture (nouveaux clients), avec leur périodicité et leur TVA de référence.
  const identity = (i: Pick<CatalogItem, "client" | "projectCode" | "product">) =>
    [i.client, i.projectCode, i.product].map(norm).join("|");
  const known = new Map(items.map((i) => [identity(i), i]));
  for (const ref of referential.items) {
    const hit = known.get(identity(ref));
    if (hit) {
      hit.vatPercent ??= ref.vatPercent;
      hit.startDate ??= ref.startDate;
      continue;
    }
    items.push({ ...ref, frequency: ref.frequency ?? "Monthly" });
  }
  return items;
}

/**
 * Catalogues de la saisie des Professional Services (clients, projets, sous-catégories de revenu) tirés
 * des factures de Fact_Revenue : lignes de licences (clients, projets) et lignes de services (sous-catégories).
 */
export async function mrrPsCatalog(): Promise<PsCatalog> {
  await requireUser();
  const db = await getDb();
  const [facts, referential] = await Promise.all([loadFactRevenueRows(db), loadReferentialCatalog(db)]);
  // Clients et projets de la base clients, avec ceux des factures s'il y en a.
  const base: PsCatalog = { ...EMPTY_PS_CATALOG, clients: referential.clients };
  const fromReferential = referential.projects.map((p) => ({ ...p, product: null }));
  if (!facts.snapshot) return mergePsCatalog(base, { lines: fromReferential, ps: [] });
  const actuals = deriveActuals(facts.lines, { closingMonth: "2999-12", fromMonth: "1900-01" });
  return mergePsCatalog(base, {
    lines: [...actuals.licensing.map((i) => ({ ...i, product: null })), ...fromReferential],
    ps: actuals.ps,
  });
}

/** Budget d'une année future : prolonge l'horizon du brouillon jusqu'à décembre de `targetYear`. */
export async function addMrrYear(versionId: string, revision: number, targetYear: number) {
  const user = await requireEditor();
  const lang = await currentLang();
  const result = await extendHorizon(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    revision: z.number().int().positive().parse(revision),
    targetYear: z.number().int().min(2000).max(2100).parse(targetYear),
    actor: user.email,
  });
  return mrrState(result.versionId);
}

/** Retire la dernière année ajoutée si elle est intacte (sinon refus avec explication). */
export async function removeMrrLastYear(versionId: string, revision: number) {
  const user = await requireEditor();
  const lang = await currentLang();
  const result = await removeLastHorizonYear(await getDb(), {
    lang,
    versionId: z.uuid().parse(versionId),
    revision: z.number().int().positive().parse(revision),
    actor: user.email,
  });
  return mrrState(result.versionId);
}
