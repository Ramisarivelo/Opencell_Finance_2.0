import type { IsoMonth } from "@/lib/core/dates";
import { frMoney, frMonth } from "@/lib/core/format";
import { D, type Dec, ZERO } from "@/lib/core/money";
import type { Horizon, LineUpdate, MrrLine, MrrPatch, NewLine } from "./model";
import { isActualMonth, NEW_ID_PREFIX } from "./model";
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
  product: string;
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

function describeLine(line: Pick<MrrLine, "client" | "projectCode" | "product">): string {
  return `${line.client} · ${line.projectCode} · ${line.product}`;
}

function signedMoney(value: Dec | string): string {
  const text = frMoney(value);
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
    product,
    frequency: draft.frequency,
    vatPercent: draft.vatPercent,
  };
  const line: MrrLine = {
    id: tempId,
    scenarioId: ctx.scenarioId,
    client,
    projectCode,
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
    summary = `MRR modifié — ${describeLine(line)}, ${frMonth(request.month)} : ${frMoney(before)} → ${frMoney(
      request.value.replace(",", "."),
    )} (${SCOPE_LABELS[request.scope]})`;
    if (request.scope === "month") {
      notes.push("Le mois suivant comporte un mouvement compensatoire ; vérifiez l'aperçu.");
    }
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
  return { patch, afterLines, changedLineIds: [line.id], notes, summary };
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
