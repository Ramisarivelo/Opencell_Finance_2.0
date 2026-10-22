import type { Db } from "@/lib/db";
import { type EditMeta, type EditRequest, editSummary, inversePatch, planEdit } from "../engine/edit";
import type { MrrPatch } from "../engine/model";
import { MovementOperationError } from "../engine/operations";
import { type PsGridRequest, planPsGrid } from "../engine/ps-grid";
import { mergePatches, retargetRequest } from "../engine/scope";
import { type Lang, mrrT } from "../i18n";
import { applyPatch, loadVersion } from "./repository";

/**
 * Modifications appliquées à plusieurs scénarios d'un brouillon en une seule transaction : le MRR
 * (mouvements, niveaux, attributs) et les Professional Services. Chaque scénario garde sa propre entrée
 * de journal ; un scénario qui ne peut pas recevoir la modification est ignoré et signalé, et si aucun ne
 * la reçoit rien n'est écrit. L'authentification est faite par les Server Actions appelantes.
 */

export type ScopeSkip = { scenario: string; reason: string };

export type ScopedEditOutcome = {
  versionId: string;
  revision: number;
  undoPatch: MrrPatch;
  summary: string;
  /** Métadonnées pour l'annulation ; nul quand plusieurs scénarios ont été modifiés. */
  meta: EditMeta | null;
  applied: string[];
  skipped: ScopeSkip[];
};

async function loadDraft(db: Db, versionId: string, targetScenarioIds: string[], lang: Lang) {
  const t = mrrT(lang);
  const data = await loadVersion(db, versionId);
  if (!data) throw new Error(t("repo.err.scenarioNotFound"));
  if (data.version.status !== "DRAFT") throw new Error(t("actions.frozenEdit"));
  const wanted = new Set(targetScenarioIds);
  const targets = data.scenarios.filter((s) => wanted.has(s.id));
  if (targets.length !== wanted.size) throw new Error(t("repo.err.scenarioNotFound"));
  return { data, targets };
}

function nothingApplicable(lang: Lang, skipped: ScopeSkip[]): Error {
  return new Error(
    mrrT(lang)("edit.errors.scopeNone", {
      reasons: skipped.map((s) => `${s.scenario} (${s.reason})`).join(" ; "),
    }),
  );
}

export async function applyScopedEdit(
  db: Db,
  input: {
    versionId: string;
    revision: number;
    sourceScenarioId: string;
    targetScenarioIds: string[];
    request: EditRequest;
    actor: string;
    lang: Lang;
  },
): Promise<ScopedEditOutcome> {
  const { lang } = input;
  const t = mrrT(lang);
  const { data, targets } = await loadDraft(db, input.versionId, input.targetScenarioIds, lang);
  const source = data.scenarios.find((s) => s.id === input.sourceScenarioId);
  if (!source) throw new Error(t("repo.err.scenarioNotFound"));
  const sourceLines = data.lines.filter((l) => l.scenarioId === source.id);

  const plans: {
    scenario: (typeof targets)[number];
    lines: typeof sourceLines;
    plan: ReturnType<typeof planEdit>;
  }[] = [];
  const skipped: ScopeSkip[] = [];
  for (const scenario of targets) {
    const lines = data.lines.filter((l) => l.scenarioId === scenario.id);
    const mapped =
      scenario.id === source.id ? input.request : retargetRequest(input.request, sourceLines, lines);
    if (!mapped) {
      skipped.push({
        scenario: scenario.code,
        reason: t("edit.errors.scopeLineMissing", { scenario: scenario.code }),
      });
      continue;
    }
    try {
      plans.push({
        scenario,
        lines,
        plan: planEdit(
          { scenarioId: scenario.id, lines, horizon: data.horizon, closingMonth: data.closingMonth, lang },
          mapped,
        ),
      });
    } catch (error) {
      if (!(error instanceof MovementOperationError)) throw error;
      skipped.push({ scenario: scenario.code, reason: error.message });
    }
  }
  if (plans.length === 0) throw nothingApplicable(lang, skipped);

  const outcome = await db.transaction(async (tx) => {
    let revision = input.revision;
    let versionId = input.versionId;
    const undoPatches: MrrPatch[] = [];
    for (const { scenario, lines, plan } of plans) {
      // Transaction imbriquée (point de sauvegarde) : tout ou rien sur l'ensemble des scénarios.
      const result = await applyPatch(tx as unknown as Db, {
        lang,
        versionId: input.versionId,
        revision,
        patch: plan.patch,
        actor: input.actor,
        kind: "mrr.edit",
        summary: editSummary(plan.meta, "fr"),
        meta: { ...plan.meta, scenarioCode: scenario.code },
      });
      revision = result.revision;
      versionId = result.versionId;
      undoPatches.push(inversePatch(lines, plan.patch, result.ids));
    }
    return { revision, versionId, undoPatch: mergePatches(undoPatches) };
  });
  const first = plans[0];
  return {
    ...outcome,
    summary: first.plan.summary,
    meta: plans.length === 1 ? { ...first.plan.meta, scenarioCode: first.scenario.code } : null,
    applied: plans.map((p) => p.scenario.code),
    skipped,
  };
}

export type PsGridOutcome = { versionId: string; applied: string[]; skipped: ScopeSkip[] };

export async function applyPsGrid(
  db: Db,
  input: {
    versionId: string;
    revision: number;
    targetScenarioIds: string[];
    request: PsGridRequest;
    actor: string;
    lang: Lang;
  },
): Promise<PsGridOutcome> {
  const { lang, request } = input;
  const t = mrrT(lang);
  const { data, targets } = await loadDraft(db, input.versionId, input.targetScenarioIds, lang);
  const plans: { scenario: (typeof targets)[number]; plan: ReturnType<typeof planPsGrid> }[] = [];
  const skipped: ScopeSkip[] = [];
  for (const scenario of targets) {
    try {
      const plan = planPsGrid(
        { scenarioId: scenario.id, rows: data.ps, closingMonth: data.closingMonth, lang },
        request,
      );
      if (plan.changes > 0) plans.push({ scenario, plan });
      else skipped.push({ scenario: scenario.code, reason: t("edit.errors.noChange") });
    } catch (error) {
      if (!(error instanceof MovementOperationError)) throw error;
      skipped.push({ scenario: scenario.code, reason: error.message });
    }
  }
  if (plans.length === 0) throw nothingApplicable(lang, skipped);

  const kind = request.mode === "delete" ? "ps-delete" : "ps-save";
  const label = `${request.identity.client} · ${request.identity.projectCode} · ${request.identity.product}`;
  const versionId = await db.transaction(async (tx) => {
    let revision = input.revision;
    let current = input.versionId;
    for (const { scenario, plan } of plans) {
      const result = await applyPatch(tx as unknown as Db, {
        lang,
        versionId: input.versionId,
        revision,
        patch: { ps: plan.ps },
        actor: input.actor,
        kind,
        summary: `${kind} : ${scenario.code} · ${label}`,
        msg: {
          code: request.mode === "delete" ? "manage.psGridDelete" : "manage.psGrid",
          params: { label: `${scenario.code} · ${label}` },
        },
      });
      revision = result.revision;
      current = result.versionId;
    }
    return current;
  });
  return { versionId, applied: plans.map((p) => p.scenario.code), skipped };
}
