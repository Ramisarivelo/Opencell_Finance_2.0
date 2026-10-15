import type { IsoMonth } from "@/lib/core/dates";
import { frMoney, frMonth } from "@/lib/core/format";
import { D, type Dec, ZERO } from "@/lib/core/money";
import type { Horizon, LineUpdate, MrrLine, MrrPatch, NewLine } from "./model";
import { isActualMonth, NEW_ID_PREFIX, projectLabel } from "./model";
import { MovementOperationError, type MovementScope, shiftLevel, simulateMovement } from "./operations";
import { computeScenario, horizonMonths, linesToRows, type MonthBridge } from "./scenario";
import type { Frequency, MovementType } from "./schema";

/**
 * Éditions du module : une demande de l'utilisateur (ajouter / modifier /
 * supprimer un mouvement, changer le niveau de MRR d'une ligne, créer une ligne)
 * devient un `MrrPatch` appliqué par le serveur, plus un aperçu avant / après
 * du pont. Les mois réels (≤ clôture) ne sont jamais modifiés.
 */

export type NewLineDraft = {
  client: string;
  projectCode: string;
  projectName?: string | null;
  product: string;
  startDate?: string | null;
  frequency: Frequency;
  vatPercent: "0" | "20" | null;
};

export type EditRequest =
  | {
      kind: "movement";
      action: "add" | "modify" | "cancel";
      type: MovementType;
      lineId: string | null;
      newLine?: NewLineDraft;
      month: IsoMonth;
      amount?: string | null;
      scope: MovementScope;
      endMonth?: IsoMonth | null;
    }
  | {
      kind: "level";
      lineId: string | null;
      newLine?: NewLineDraft;
      month: IsoMonth;
      value: string;
      scope: MovementScope;
      endMonth?: IsoMonth | null;
    }
  | { kind: "attributes"; lineId: string; update: Omit<LineUpdate, "id"> }
  | { kind: "delete-line"; lineId: string };

/**
 * Métadonnées structurées d'une édition, rangées dans le journal (`detail.meta`)
 * pour reconstituer l'historique d'un mouvement (identité + mois + type).
 */
export type EditMeta = {
  kind: "movement" | "level" | "attributes" | "delete-line" | "undo";
  action?: "add" | "modify" | "cancel";
  type?: MovementType;
  scenarioCode: string;
  identity: { client: string; projectCode: string; projectName: string | null; product: string };
  month?: IsoMonth;
  endMonth?: IsoMonth | null;
  scope?: MovementScope;
  /** Montant du mouvement (signé) ou MRR du mois avant / après l'édition, chaînes décimales. */
  before?: string | null;
  after?: string | null;
};

export type EditContext = {
  scenarioId: string;
  lines: MrrLine[];
  horizon: Horizon;
  closingMonth: IsoMonth;
};

export type EditPlan = {
  patch: MrrPatch;
  /** Lignes du scénario après l'édition (pour la mise à jour optimiste). */
  afterLines: MrrLine[];
  changedLineIds: string[];
  notes: string[];
  summary: string;
  /** Métadonnées pour l'historique (le code du scénario est ajouté par le serveur). */
  meta: Omit<EditMeta, "scenarioCode">;
};

export const SCOPE_LABELS: Record<MovementScope, string> = {
  future: "jusqu'à la fin de l'horizon",
  month: "ce mois uniquement",
  period: "sur une période",
};

const TYPE_LABELS: Record<MovementType, string> = {
  New: "New",
  Upsell: "Upsell",
  Downsell: "Downsell",
  Churn: "Churn",
};

let tempCounter = 0;
export function newTempId(): string {
  tempCounter += 1;
  return `${NEW_ID_PREFIX}${Date.now().toString(36)}-${tempCounter}`;
}

function describeLine(line: Pick<MrrLine, "client" | "projectCode" | "product" | "projectName">): string {
  return `${line.client} · ${projectLabel(line.projectCode, line.projectName)} · ${line.product}`;
}

function identityOf(line: Pick<MrrLine, "client" | "projectCode" | "product" | "projectName">) {
  return {
    client: line.client,
    projectCode: line.projectCode,
    projectName: line.projectName ?? null,
    product: line.product,
  };
}

function signedMoney(value: Dec | string): string {
  const text = frMoney(value, 0);
  return typeof value === "string" ? text : value.gt(0) ? `+${text}` : text;
}

function assertForecast(month: IsoMonth, closingMonth: IsoMonth) {
  if (isActualMonth(month, closingMonth)) {
    throw new MovementOperationError(
      `${frMonth(month, true)} est un mois réel (≤ clôture ${frMonth(closingMonth)}) : il provient des factures et reste verrouillé.`,
    );
  }
}

function resolveLine(ctx: EditContext, lineId: string | null, draft?: NewLineDraft) {
  if (lineId) {
    const line = ctx.lines.find((candidate) => candidate.id === lineId);
    if (!line) throw new MovementOperationError("Ligne MRR introuvable dans ce scénario.");
    return { line, created: null as NewLine | null };
  }
  if (!draft) throw new MovementOperationError("Choisissez une ligne ou décrivez la nouvelle ligne.");
  const client = draft.client.trim();
  const projectCode = draft.projectCode.trim();
  const product = draft.product.trim();
  if (!client || !projectCode || !product) {
    throw new MovementOperationError("Client, projet (code) et produit sont obligatoires.");
  }
  const key = identityKey({ client, projectCode, product });
  if (ctx.lines.some((candidate) => identityKey(candidate) === key)) {
    throw new MovementOperationError("Cette ligne existe déjà dans le scénario : sélectionnez-la.");
  }
  const tempId = newTempId();
  const created: NewLine = {
    tempId,
    scenarioId: ctx.scenarioId,
    client,
    projectCode,
    projectName: draft.projectName?.trim() || null,
    product,
    startDate: draft.startDate || null,
    frequency: draft.frequency,
    vatPercent: draft.vatPercent,
  };
  const line: MrrLine = {
    id: tempId,
    scenarioId: ctx.scenarioId,
    client,
    projectCode,
    projectName: draft.projectName?.trim() || null,
    startDate: draft.startDate || null,
    product,
    frequency: draft.frequency,
    vatPercent: draft.vatPercent,
    origin: "manual",
    position: ctx.lines.length,
    values: {},
  };
  return { line, created };
}

/** Clé d'identité normalisée (casse et espaces ignorés) d'une ligne d'un scénario. */
export function identityKey(line: { client: string; projectCode: string; product: string }): string {
  return [line.client, line.projectCode, line.product].map((v) => v.trim().toLowerCase()).join("\u0000");
}

function valuesFromRows(rows: { period: IsoMonth; mrr: Dec | null }[]): Record<IsoMonth, string> {
  const values: Record<IsoMonth, string> = {};
  for (const row of rows) if (row.mrr && !row.mrr.eq(0)) values[row.period] = row.mrr.toFixed(2);
  return values;
}

function valuePatch(before: MrrLine, after: MrrLine, months: IsoMonth[], closingMonth: IsoMonth) {
  const changes: { lineId: string; month: IsoMonth; amount: string }[] = [];
  for (const month of months) {
    if (new D(before.values[month] ?? "0").eq(new D(after.values[month] ?? "0"))) continue;
    if (isActualMonth(month, closingMonth)) {
      throw new MovementOperationError("L'opération modifierait un mois réel : elle est refusée.");
    }
    changes.push({ lineId: after.id, month, amount: after.values[month] ?? "0" });
  }
  return changes;
}

export function planEdit(ctx: EditContext, request: EditRequest): EditPlan {
  if (request.kind === "attributes") {
    const line = ctx.lines.find((candidate) => candidate.id === request.lineId);
    if (!line) throw new MovementOperationError("Ligne MRR introuvable.");
    const identityChanged =
      (request.update.client !== undefined && request.update.client !== line.client) ||
      (request.update.projectCode !== undefined && request.update.projectCode !== line.projectCode) ||
      (request.update.product !== undefined && request.update.product !== line.product);
    if (identityChanged && Object.keys(line.values).some((m) => isActualMonth(m, ctx.closingMonth))) {
      throw new MovementOperationError(
        "Cette ligne porte des mois réels issus des factures : son identité (client, projet, produit) ne peut pas changer.",
      );
    }
    const updated: MrrLine = {
      ...line,
      ...Object.fromEntries(Object.entries(request.update).filter(([, v]) => v !== undefined)),
    };
    if (identityChanged) {
      const key = identityKey(updated);
      if (ctx.lines.some((c) => c.id !== line.id && identityKey(c) === key)) {
        throw new MovementOperationError("Une autre ligne du scénario porte déjà cette identité.");
      }
    }
    return {
      patch: { lines: { update: [{ id: line.id, ...request.update }] } },
      afterLines: ctx.lines.map((c) => (c.id === line.id ? updated : c)),
      changedLineIds: [line.id],
      notes: [],
      summary: `Ligne modifiée — ${describeLine(updated)}`,
      meta: { kind: "attributes", identity: identityOf(updated) },
    };
  }
  if (request.kind === "delete-line") {
    const line = ctx.lines.find((candidate) => candidate.id === request.lineId);
    if (!line) throw new MovementOperationError("Ligne MRR introuvable.");
    if (Object.keys(line.values).some((m) => isActualMonth(m, ctx.closingMonth))) {
      throw new MovementOperationError(
        "Cette ligne porte des mois réels issus des factures : elle ne peut pas être supprimée. Arrêtez-la par un churn.",
      );
    }
    return {
      patch: { lines: { delete: [line.id] } },
      afterLines: ctx.lines.filter((c) => c.id !== line.id),
      changedLineIds: [line.id],
      notes: [],
      summary: `Ligne supprimée — ${describeLine(line)}`,
      meta: { kind: "delete-line", identity: identityOf(line) },
    };
  }

  assertForecast(request.month, ctx.closingMonth);
  if (request.scope === "period") {
    if (!request.endMonth) throw new MovementOperationError("Choisissez le dernier mois de la période.");
    assertForecast(request.endMonth, ctx.closingMonth);
  }
  const { line, created } = resolveLine(ctx, request.lineId, request.newLine);
  const allMonths = horizonMonths(ctx.horizon);
  const rows = linesToRows([line], ctx.horizon, ctx.scenarioId);
  let afterValues: Record<IsoMonth, string>;
  let notes: string[] = [];
  let summary: string;
  let meta: EditPlan["meta"];
  if (request.kind === "movement") {
    const simulation = simulateMovement(
      rows,
      {
        scenario: ctx.scenarioId,
        client: line.client,
        projectCode: line.projectCode,
        product: line.product,
        seriesId: line.id,
        period: request.month,
        action: request.action,
        movement: request.type,
        scope: request.scope,
        amount: request.action === "cancel" ? null : request.amount,
        endPeriod: request.scope === "period" ? request.endMonth : null,
      },
      { openingConvention: "reference" },
    );
    afterValues = valuesFromRows(simulation.afterRows);
    notes = simulation.notes;
    const verb = request.action === "add" ? "ajouté" : request.action === "modify" ? "modifié" : "supprimé";
    const before = simulation.beforeCalculated.find((row) => row.period === request.month);
    const field = { New: "newMrr", Upsell: "upsell", Downsell: "downsell", Churn: "churn" } as const;
    const oldAmount = before ? before[field[request.type]] : ZERO;
    const amountText =
      request.action === "add"
        ? signedMoney(simulation.operation.amount)
        : request.action === "modify"
          ? `${signedMoney(oldAmount)} → ${signedMoney(simulation.operation.amount)}`
          : signedMoney(oldAmount);
    summary = `${TYPE_LABELS[request.type]} ${verb} — ${describeLine(line)}, ${frMonth(request.month)} : ${amountText} (${SCOPE_LABELS[request.scope]})`;
    meta = {
      kind: "movement",
      action: request.action,
      type: request.type,
      identity: identityOf(line),
      month: request.month,
      endMonth: request.scope === "period" ? (request.endMonth ?? null) : null,
      scope: request.scope,
      before: request.action === "add" ? null : oldAmount.toFixed(2),
      after: request.action === "cancel" ? null : new D(simulation.operation.amount).toFixed(2),
    };
  } else {
    const result = shiftLevel(rows, {
      seriesId: line.id,
      period: request.month,
      value: request.value,
      scope: request.scope,
      endPeriod: request.endMonth,
    });
    afterValues = valuesFromRows(result.afterRows);
    const before = line.values[request.month] ?? "0";
    summary = `MRR modifié — ${describeLine(line)}, ${frMonth(request.month)} : ${frMoney(before, 0)} → ${frMoney(
      request.value.replace(",", "."),
      0,
    )} (${SCOPE_LABELS[request.scope]})`;
    if (request.scope === "month") {
      notes.push("Le mois suivant comporte un mouvement compensatoire ; vérifiez l'aperçu.");
    }
    meta = {
      kind: "level",
      identity: identityOf(line),
      month: request.month,
      endMonth: request.scope === "period" ? (request.endMonth ?? null) : null,
      scope: request.scope,
      before: new D(before).toFixed(2),
      after: new D(request.value.replace(",", ".")).toFixed(2),
    };
  }
  const afterLine: MrrLine = { ...line, values: afterValues };
  const values = valuePatch(line, afterLine, allMonths, ctx.closingMonth);
  if (values.length === 0 && !created) {
    throw new MovementOperationError("Aucun changement à enregistrer.");
  }
  const patch: MrrPatch = { values };
  if (created) patch.lines = { create: [created] };
  const afterLines = created
    ? [...ctx.lines, afterLine]
    : ctx.lines.map((candidate) => (candidate.id === line.id ? afterLine : candidate));
  return { patch, afterLines, changedLineIds: [line.id], notes, summary, meta };
}

export type ImpactRow = { month: IsoMonth; actual: boolean; before: MonthBridge; after: MonthBridge };
export type ImpactPreview = {
  rows: ImpactRow[];
  yearEnds: { year: number; month: IsoMonth; before: Dec; after: Dec }[];
};

const METRICS = ["opening", "newMrr", "upsell", "downsell", "churn", "closing"] as const;

/**
 * Aperçu de l'impact sur le pont : seules les lignes modifiées sont
 * recalculées, puis reportées sur les agrégats mensuels du scénario.
 */
export function previewImpact(
  monthly: MonthBridge[],
  beforeLines: MrrLine[],
  afterLines: MrrLine[],
  changedLineIds: string[],
  horizon: Horizon,
  closingMonth: IsoMonth,
): ImpactPreview {
  const ids = new Set(changedLineIds);
  const before = computeScenario(
    beforeLines.filter((line) => ids.has(line.id)),
    horizon,
    closingMonth,
  ).monthly;
  const after = computeScenario(
    afterLines.filter((line) => ids.has(line.id)),
    horizon,
    closingMonth,
  ).monthly;
  const rows: ImpactRow[] = [];
  monthly.forEach((bridge, index) => {
    const b = before[index];
    const a = after[index];
    if (!b || !a) return;
    const next = { ...bridge };
    let changed = false;
    for (const metric of [...METRICS, "carryOver", "bridgeGap", "identityGap"] as const) {
      const delta = a[metric].minus(b[metric]);
      if (!delta.eq(0)) {
        next[metric] = bridge[metric].plus(delta);
        if ((METRICS as readonly string[]).includes(metric)) changed = true;
      }
    }
    if (changed) rows.push({ month: bridge.month, actual: bridge.actual, before: bridge, after: next });
  });
  const yearEnds: ImpactPreview["yearEnds"] = [];
  const years = new Set(monthly.map((bridge) => Number(bridge.month.slice(0, 4))));
  for (const year of years) {
    const indexes = monthly
      .map((bridge, index) => [bridge, index] as const)
      .filter(([b]) => b.month.startsWith(`${year}-`));
    const last = indexes[indexes.length - 1];
    if (!last) continue;
    const [bridge, index] = last;
    const delta = after[index].closing.minus(before[index].closing);
    if (!delta.eq(0)) {
      yearEnds.push({ year, month: bridge.month, before: bridge.closing, after: bridge.closing.plus(delta) });
    }
  }
  return { rows, yearEnds };
}

/**
 * Patch inverse d'une édition appliquée (« Annuler » du toast) : remet les valeurs
 * d'avant, supprime les lignes créées, recrée les lignes supprimées, restaure leurs attributs.
 * `before` = lignes du scénario avant l'édition ; `ids` = identifiants temporaires → réels.
 */
export function inversePatch(before: MrrLine[], patch: MrrPatch, ids: Record<string, string>): MrrPatch {
  const byId = new Map(before.map((line) => [line.id, line]));
  const real = (id: string) => ids[id] ?? id;
  const created = new Set((patch.lines?.create ?? []).map((line) => real(line.tempId)));
  const inverse: MrrPatch = {};
  const values = (patch.values ?? [])
    .map((v) => ({ lineId: real(v.lineId), month: v.month }))
    .filter((v) => !created.has(v.lineId) && byId.has(v.lineId))
    .map((v) => ({ ...v, amount: byId.get(v.lineId)?.values[v.month] ?? "0" }));
  if (values.length) inverse.values = values;
  const lines: NonNullable<MrrPatch["lines"]> = {};
  if (created.size) lines.delete = [...created];
  const updates = (patch.lines?.update ?? []).flatMap((update) => {
    const line = byId.get(update.id);
    if (!line) return [];
    const restore: LineUpdate = { id: line.id };
    for (const key of [
      "client",
      "projectCode",
      "projectName",
      "product",
      "startDate",
      "frequency",
      "vatPercent",
    ] as const) {
      if (update[key] !== undefined) (restore as Record<string, unknown>)[key] = line[key] ?? null;
    }
    return [restore];
  });
  if (updates.length) lines.update = updates;
  const recreated: NewLine[] = [];
  const restoredValues: NonNullable<MrrPatch["values"]> = [];
  for (const id of patch.lines?.delete ?? []) {
    const line = byId.get(id);
    if (!line) continue;
    const tempId = `${NEW_ID_PREFIX}undo-${id}`;
    recreated.push({
      tempId,
      scenarioId: line.scenarioId,
      client: line.client,
      projectCode: line.projectCode,
      projectName: line.projectName ?? null,
      product: line.product,
      startDate: line.startDate ?? null,
      frequency: line.frequency,
      vatPercent: line.vatPercent,
    });
    for (const [month, amount] of Object.entries(line.values)) {
      restoredValues.push({ lineId: tempId, month, amount });
    }
  }
  if (recreated.length) lines.create = recreated;
  if (restoredValues.length) inverse.values = [...(inverse.values ?? []), ...restoredValues];
  if (Object.keys(lines).length) inverse.lines = lines;
  return inverse;
}
