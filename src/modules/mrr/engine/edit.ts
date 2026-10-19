import { addMonths, type IsoMonth, monthRange } from "@/lib/core/dates";
import { frMoney, frMonth } from "@/lib/core/format";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { codeKeyOf, explainClass, isMovementClass } from "./codes";
import type { Horizon, LineUpdate, MrrLine, MrrPatch, NewLine } from "./model";
import { isActualMonth, NEW_ID_PREFIX, projectLabel } from "./model";
import { MovementOperationError, type MovementScope } from "./operations";
import { computeScenario, horizonMonths, type MonthBridge } from "./scenario";
import { type Frequency, type MovementType, movementSign, parseAmount } from "./schema";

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
      action: "add" | "modify" | "cancel" | "shift";
      type: MovementType;
      lineId: string | null;
      newLine?: NewLineDraft;
      /** Mois d'effet ; pour `shift`, mois d'origine du mouvement. */
      month: IsoMonth;
      amount?: string | null;
      scope: MovementScope;
      endMonth?: IsoMonth | null;
      /** `shift` : mois d'arrivée du mouvement (mois de prévision de l'horizon). */
      toMonth?: IsoMonth | null;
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
  action?: "add" | "modify" | "cancel" | "shift";
  type?: MovementType;
  scenarioCode: string;
  identity: { client: string; projectCode: string; projectName: string | null; product: string };
  month?: IsoMonth;
  /** Décalage : mois d'arrivée et type du mouvement une fois reclassé par la règle DAX. */
  toMonth?: IsoMonth;
  toType?: MovementType;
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

const TYPE_ARTICLES: Record<string, string> = {
  New: "du New",
  Reactivation: "de la Reactivation",
  Upsell: "de l'Upsell",
  Downsell: "du Downsell",
  Churn: "du Churn",
};

/** « de l'Upsell » (mouvement avec son article). */
function typeWithArticle(type: string): string {
  return TYPE_ARTICLES[type] ?? `du ${type}`;
}

/** « de mars à avril 2026 », « d'avril à juin 2026 » ou « de décembre 2026 à janvier 2027 ». */
export function shiftLabel(from: IsoMonth, to: IsoMonth): string {
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const start = sameYear ? frMonth(from, true).replace(/ \d{4}$/, "") : frMonth(from, true);
  return `${/^[aeiouyéèh]/i.test(start) ? "d'" : "de "}${start} à ${frMonth(to, true)}`;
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
  const isShift = request.kind === "movement" && request.action === "shift";
  if (request.scope === "period" && !isShift) {
    if (!request.endMonth) throw new MovementOperationError("Choisissez le dernier mois de la période.");
    assertForecast(request.endMonth, ctx.closingMonth);
  }
  const { line, created } = resolveLine(ctx, request.lineId, request.newLine);
  const allMonths = horizonMonths(ctx.horizon);
  const monthIdx = allMonths.indexOf(request.month);
  if (monthIdx < 1) throw new MovementOperationError("Mois hors de l'horizon.");
  const endMonth =
    request.scope === "future"
      ? ctx.horizon.end
      : request.scope === "month"
        ? request.month
        : (request.endMonth ?? request.month);
  if (endMonth < request.month) throw new MovementOperationError("Fin de portée invalide.");
  const universe = created ? [...ctx.lines, line] : ctx.lines;
  const codeKey = codeKeyOf(line.projectCode);
  const codeLines = universe.filter((candidate) => codeKeyOf(candidate.projectCode) === codeKey);
  const beforeCode = computeScenario(codeLines, ctx.horizon, ctx.closingMonth).codes[0];
  const oldType = beforeCode.types[monthIdx];
  const oldDelta = beforeCode.delta[monthIdx];
  const codeLabel = line.projectCode;

  /** Ajoute `delta` au MRR d'une ligne sur la portée choisie (jamais sous zéro). */
  const shifted = (target: MrrLine, delta: Dec, span?: { from: IsoMonth; to: IsoMonth }): MrrLine => {
    const values = { ...target.values };
    for (const month of monthRange(span?.from ?? request.month, span?.to ?? endMonth)) {
      const next = new D(values[month] ?? "0").plus(delta);
      if (next.lt(0)) {
        throw new MovementOperationError(
          `L'opération induit un MRR négatif en ${month.slice(5)}/${month.slice(0, 4)}.`,
        );
      }
      if (next.eq(0)) delete values[month];
      else values[month] = next.toFixed(2);
    }
    return { ...target, values };
  };

  const shifts = new Map<string, Dec>();
  /** Décalage d'un mouvement : plage de mois propre à chaque ligne (entre le mois d'origine et d'arrivée). */
  const spans = new Map<string, { from: IsoMonth; to: IsoMonth }>();
  let notes: string[] = [];
  let summary: string;
  let meta: EditPlan["meta"];
  let expected: { type: MovementType; amount: Dec } | null = null;
  let toIdx = -1;
  if (request.kind === "movement" && request.action === "shift") {
    const toMonth = request.toMonth;
    if (!toMonth) throw new MovementOperationError("Choisissez le mois d'arrivée du mouvement.");
    if (toMonth === request.month) {
      throw new MovementOperationError("Le mois d'arrivée est le mois actuel : rien à décaler.");
    }
    assertForecast(toMonth, ctx.closingMonth);
    toIdx = allMonths.indexOf(toMonth);
    if (toIdx < 1) {
      throw new MovementOperationError(
        `${frMonth(toMonth, true)} est hors de l'horizon (${frMonth(ctx.horizon.start)} → ${frMonth(ctx.horizon.end)}).`,
      );
    }
    if (oldDelta.eq(0) || !isMovementClass(oldType)) {
      throw new MovementOperationError("Le mouvement demandé n'existe pas au mois d'origine.");
    }
    // Le mouvement du code = écart de chaque ligne du code au mois d'origine. Le déplacer de A vers B :
    // le niveau de MRR de chaque ligne bouge seulement entre les deux mois (B > A : retour au niveau
    // précédent de A à B−1 ; B < A : niveau du mouvement de B à A−1). Après les deux mois, rien ne change.
    const later = toMonth > request.month;
    for (const member of codeLines) {
      const d = new D(member.values[request.month] ?? "0").minus(
        new D(member.values[addMonths(request.month, -1)] ?? "0"),
      );
      if (d.eq(0)) continue;
      shifts.set(member.id, later ? d.neg() : d);
      spans.set(
        member.id,
        later
          ? { from: request.month, to: addMonths(toMonth, -1) }
          : { from: toMonth, to: addMonths(request.month, -1) },
      );
    }
  }
  if (request.kind === "movement") {
    let amount: Dec | null;
    try {
      amount = parseAmount(request.amount);
    } catch (error) {
      throw new MovementOperationError((error as Error).message);
    }
    if (request.action === "shift") {
      // Écarts de lignes et plages déjà calculés ci-dessus.
    } else if (request.action === "cancel") {
      // Annuler le mouvement du code = annuler l'écart de chaque ligne du code ce mois-là.
      if (oldDelta.eq(0) || !isMovementClass(oldType)) {
        throw new MovementOperationError("Le mouvement demandé n'existe pas au mois d'effet.");
      }
      for (const member of codeLines) {
        const d = new D(member.values[request.month] ?? "0").minus(
          new D(member.values[addMonths(request.month, -1)] ?? "0"),
        );
        if (!d.eq(0)) shifts.set(member.id, d.neg());
      }
    } else {
      if (amount === null || amount.eq(0)) {
        throw new MovementOperationError("Saisissez un montant non nul ; pour supprimer, utilisez delete.");
      }
      if (request.action === "add") {
        const positive = movementSign(request.type) === 1;
        if ((positive && amount.lt(0)) || (!positive && amount.gt(0))) {
          throw new MovementOperationError(
            "New, Reactivation et Upsell sont positifs ; Downsell et Churn négatifs.",
          );
        }
        shifts.set(line.id, amount);
        expected = { type: request.type, amount };
      } else {
        if (oldDelta.eq(0) || !isMovementClass(oldType)) {
          throw new MovementOperationError("Le mouvement demandé n'existe pas au mois d'effet.");
        }
        shifts.set(line.id, amount.minus(oldDelta));
        expected = { type: oldType, amount };
      }
    }
    if (request.action === "shift") {
      const toMonth = request.toMonth as IsoMonth;
      summary = `Décalage ${typeWithArticle(oldType)} ${shiftLabel(request.month, toMonth)} — ${describeLine(line)} : ${signedMoney(oldDelta)}`;
      meta = {
        kind: "movement",
        action: "shift",
        type: oldType as MovementType,
        identity: identityOf(line),
        month: request.month,
        toMonth,
        toType: oldType as MovementType,
        endMonth: null,
        scope: "future",
        before: oldDelta.toFixed(2),
        after: oldDelta.toFixed(2),
      };
    } else {
      const verb = request.action === "add" ? "ajouté" : request.action === "modify" ? "modifié" : "supprimé";
      const shownType = request.action === "add" ? request.type : oldType;
      const amountText =
        request.action === "add"
          ? signedMoney(amount ?? ZERO)
          : request.action === "modify"
            ? `${signedMoney(oldDelta)} → ${signedMoney(amount ?? ZERO)}`
            : signedMoney(oldDelta);
      summary = `${shownType} ${verb} — ${describeLine(line)}, ${frMonth(request.month)} : ${amountText} (${SCOPE_LABELS[request.scope]})`;
      meta = {
        kind: "movement",
        action: request.action,
        type: request.type,
        identity: identityOf(line),
        month: request.month,
        endMonth: request.scope === "period" ? (request.endMonth ?? null) : null,
        scope: request.scope,
        before: request.action === "add" ? null : oldDelta.toFixed(2),
        after: request.action === "cancel" ? null : (amount ?? ZERO).toFixed(2),
      };
    }
  } else {
    let target: Dec | null;
    try {
      target = parseAmount(request.value);
    } catch (error) {
      throw new MovementOperationError((error as Error).message);
    }
    if (target === null) throw new MovementOperationError("Saisissez un montant (0 pour arrêter la ligne).");
    if (target.lt(0)) throw new MovementOperationError("Le MRR doit être positif ou nul.");
    const current = new D(line.values[request.month] ?? "0");
    shifts.set(line.id, target.minus(current));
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
      after: target.toFixed(2),
    };
  }
  const afterUniverse = universe.map((member) => {
    const delta = shifts.get(member.id);
    return delta && !delta.eq(0) ? shifted(member, delta, spans.get(member.id)) : member;
  });
  const afterCode = computeScenario(
    afterUniverse.filter((member) => codeKeyOf(member.projectCode) === codeKey),
    ctx.horizon,
    ctx.closingMonth,
  ).codes[0];
  const newType = afterCode.types[monthIdx];
  const newDelta = afterCode.delta[monthIdx];
  // Classification DAX : elle fait foi, l'aperçu signale tout écart avec l'intention de l'utilisateur.
  if (request.kind === "movement" && request.action !== "cancel" && expected) {
    if (newType !== expected.type || !newDelta.eq(expected.amount)) {
      notes.push(
        `En ${frMonth(request.month)}, le mouvement ${explainClass(newType, request.month, afterCode.firstPeriod, codeLabel)}` +
          (newDelta.eq(expected.amount)
            ? ""
            : ` Montant du code : ${signedMoney(newDelta)} (les autres lignes du code sont incluses).`),
      );
    }
    if (isMovementClass(newType)) meta.type = newType;
  } else if (request.kind === "level" && !newDelta.eq(oldDelta)) {
    notes.push(
      `En ${frMonth(request.month)}, le code ${codeLabel} ${explainClass(newType, request.month, afterCode.firstPeriod, codeLabel).replace(/^sera classé/, "est classé")}`,
    );
  } else if (request.kind === "movement" && request.action === "shift") {
    const toMonth = request.toMonth as IsoMonth;
    const atFrom = isMovementClass(afterCode.types[monthIdx]) ? afterCode.delta[monthIdx] : ZERO;
    const atTo = afterCode.delta[toIdx];
    const toType = afterCode.types[toIdx];
    const priorTo = isMovementClass(beforeCode.types[toIdx]) ? beforeCode.delta[toIdx] : ZERO;
    notes.push(
      `Le niveau de MRR de la ligne change seulement entre ${frMonth(request.month)} et ${frMonth(toMonth)} ; les mois suivants gardent le même niveau.`,
    );
    if (!priorTo.eq(0)) {
      notes.push(
        `${frMonth(toMonth, true)} comporte déjà un mouvement du code ${codeLabel} (${beforeCode.types[toIdx]} ${signedMoney(priorTo)}) : les deux sont combinés (${signedMoney(priorTo.plus(oldDelta))}).`,
      );
    }
    if (!atFrom.eq(0)) {
      notes.push(
        `D'autres lignes du code gardent un écart en ${frMonth(request.month)} (${signedMoney(atFrom)}).`,
      );
    }
    if (isMovementClass(toType)) {
      meta.toType = toType;
      if (toType !== oldType || !atTo.eq(priorTo.plus(oldDelta))) {
        notes.push(
          `En ${frMonth(toMonth)}, le mouvement ${explainClass(toType, toMonth, afterCode.firstPeriod, codeLabel)} Montant du code : ${signedMoney(atTo)}.`,
        );
      }
    } else {
      notes.push(
        `En ${frMonth(toMonth)}, le code ${codeLabel} ${explainClass(toType, toMonth, afterCode.firstPeriod, codeLabel)}`,
      );
    }
    if (afterCode.firstPeriod !== beforeCode.firstPeriod) {
      const year = (m: IsoMonth | null) => (m ? m.slice(0, 4) : "—");
      const crossing =
        year(beforeCode.firstPeriod) !== year(afterCode.firstPeriod)
          ? ` ; l'année de création passe de ${year(beforeCode.firstPeriod)} à ${year(afterCode.firstPeriod)} (les variations de l'année de création sont des New).`
          : ".";
      notes.push(
        `Première activité du code ${codeLabel} : ${frMonth(beforeCode.firstPeriod)} → ${frMonth(afterCode.firstPeriod)}${crossing}`,
      );
    }
  } else if (request.kind === "movement" && request.action === "cancel" && !newDelta.eq(0)) {
    notes.push("D'autres lignes du code gardent un écart ce mois-là.");
  }
  const reclassified: string[] = [];
  for (let i = (toIdx < 0 ? monthIdx : Math.min(monthIdx, toIdx)) + 1; i < allMonths.length; i++) {
    if (toIdx >= 0 && (i === toIdx || i === monthIdx)) continue;
    if (beforeCode.types[i] !== afterCode.types[i]) {
      reclassified.push(`${frMonth(allMonths[i])} : ${beforeCode.types[i]} → ${afterCode.types[i]}`);
    }
  }
  if (reclassified.length) {
    notes.push(
      `Classification recalculée sur les mois suivants (${reclassified.slice(0, 3).join(" ; ")}${reclassified.length > 3 ? " …" : ""}).`,
    );
  }
  if (request.kind === "movement" && request.scope === "month") {
    notes.push("Le mois suivant comporte un mouvement compensatoire ; vérifiez l'aperçu.");
  }
  notes = [...new Set(notes)];
  const values: NonNullable<MrrPatch["values"]> = [];
  for (const [index, member] of universe.entries()) {
    const after = afterUniverse[index];
    if (after === member) continue;
    values.push(...valuePatch(member, after, allMonths, ctx.closingMonth));
  }
  if (values.length === 0 && !created) {
    throw new MovementOperationError("Aucun changement à enregistrer.");
  }
  const patch: MrrPatch = { values };
  if (created) patch.lines = { create: [created] };
  const changedLineIds = [...shifts.keys()];
  if (created && !changedLineIds.includes(line.id)) changedLineIds.push(line.id);
  return { patch, afterLines: afterUniverse, changedLineIds, notes, summary, meta };
}

export type ImpactRow = { month: IsoMonth; actual: boolean; before: MonthBridge; after: MonthBridge };
export type ImpactPreview = {
  rows: ImpactRow[];
  yearEnds: { year: number; month: IsoMonth; before: Dec; after: Dec }[];
};

const METRICS = ["opening", "newMrr", "reactivation", "upsell", "downsell", "churn", "closing"] as const;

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
  // Les mouvements se calculent par code projet : on recalcule tous les codes touchés (avant et après).
  const ids = new Set(changedLineIds);
  const codes = new Set(
    [...beforeLines, ...afterLines]
      .filter((line) => ids.has(line.id))
      .map((line) => codeKeyOf(line.projectCode)),
  );
  const inCodes = (line: MrrLine) => codes.has(codeKeyOf(line.projectCode));
  const before = computeScenario(beforeLines.filter(inCodes), horizon, closingMonth).monthly;
  const after = computeScenario(afterLines.filter(inCodes), horizon, closingMonth).monthly;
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
