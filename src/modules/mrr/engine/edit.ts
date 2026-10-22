import { addMonths, type IsoMonth, monthRange } from "@/lib/core/dates";
import { D, type Dec, toDecimal, ZERO } from "@/lib/core/money";
import { isNegativeAllowedCustomer } from "@/lib/core/negative-customer";
import { type Lang, mrrFormat, mrrT } from "../i18n";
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
 *
 * Les phrases produites (erreurs, notes de l'aperçu, résumé du journal) sont rendues dans la langue
 * `lang` du contexte (français par défaut, comme les tests du moteur) via les messages `mrr.edit.*`.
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
      /**
       * Montant signé du mouvement. `shift` : montant optionnel, appliqué au mois d'arrivée (décalage
       * ET changement de montant en une seule édition) ; vide ou égal au montant actuel = décalage seul.
       */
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
 * pour reconstituer l'historique d'un mouvement (identité + mois + type) et le texte du journal
 * dans la langue de l'utilisateur (`editSummary`).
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
  /** Annulation : nature de l'édition annulée (`before` / `after` sont alors ceux de l'annulation, inversés). */
  undoOf?: Exclude<EditMeta["kind"], "undo">;
};

export type EditContext = {
  scenarioId: string;
  lines: MrrLine[];
  horizon: Horizon;
  closingMonth: IsoMonth;
  /** Langue des phrases produites (erreurs, notes, résumé) ; français par défaut. */
  lang?: Lang;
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

/** Libellé de la durée d'effet (« jusqu'à la fin de l'horizon », « ce mois uniquement »…). */
export function scopeLabel(scope: MovementScope, lang: Lang = "fr"): string {
  return mrrT(lang)(`edit.scope.${scope}`);
}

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

/** Montant arrondi à l'euro, avec « + » devant un montant strictement positif (les chaînes restent telles quelles). */
function signedMoney(lang: Lang, value: Dec | string): string {
  const text = mrrFormat(lang).money(value, 0);
  return typeof value === "string" ? text : value.gt(0) ? `+${text}` : text;
}

/** Idem pour une chaîne décimale (méta du journal) : « + » si positif. */
function signedText(lang: Lang, value: string | null | undefined): string {
  const decimal = toDecimal(value ?? null);
  return decimal === null ? "—" : signedMoney(lang, decimal);
}

/** « de mars à avril 2026 » / « from March to April 2026 » (élision française : « d'avril à juin 2026 »). */
export function shiftLabel(from: IsoMonth, to: IsoMonth, lang: Lang = "fr"): string {
  const f = mrrFormat(lang);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const start = sameYear ? f.month(from, true).replace(/ \d{4}$/, "") : f.month(from, true);
  return mrrT(lang)("edit.shiftRange", {
    from: start,
    to: f.month(to, true),
    elide: lang === "fr" && /^[aeiouyéèh]/i.test(start) ? "yes" : "no",
  });
}

function typeKey(type: string): string {
  return ["New", "Reactivation", "Upsell", "Downsell", "Churn"].includes(type) ? type : "other";
}

/**
 * Résumé d'une édition à partir de ses métadonnées (toast, journal, historique) dans la langue demandée.
 * Pour une annulation, la phrase de l'édition d'origine est préfixée par « Annulation — ».
 */
export function editSummary(
  meta: Omit<EditMeta, "scenarioCode"> & { scenarioCode?: string },
  lang: Lang,
): string {
  const t = mrrT(lang);
  const f = mrrFormat(lang);
  if (meta.kind === "undo") {
    const original = {
      ...meta,
      kind: meta.undoOf ?? (meta.action ? "movement" : meta.before !== undefined ? "level" : "attributes"),
      before: meta.after ?? null,
      after: meta.before ?? null,
    } satisfies Omit<EditMeta, "scenarioCode">;
    return t("edit.summary.undo", { summary: editSummary(original, lang) });
  }
  const line = describeLine({
    client: meta.identity.client,
    projectCode: meta.identity.projectCode,
    projectName: meta.identity.projectName,
    product: meta.identity.product,
  });
  if (meta.kind === "attributes") return t("edit.summary.attributes", { line });
  if (meta.kind === "delete-line") return t("edit.summary.deleteLine", { line });
  const month = meta.month ? f.month(meta.month) : "—";
  const scope = scopeLabel(meta.scope ?? "future", lang);
  if (meta.kind === "level") {
    return t("edit.summary.level", {
      line,
      month,
      before: f.money(meta.before ?? "0", 0),
      after: f.money(meta.after ?? "0", 0),
      scope,
    });
  }
  const type = meta.type ?? "New";
  if (meta.action === "shift" && meta.month && meta.toMonth) {
    const amountChanged =
      meta.before != null && meta.after != null && !new D(meta.before).eq(new D(meta.after));
    return t(amountChanged ? "edit.summary.shiftAmount" : "edit.summary.shift", {
      ofType: t(`edit.ofType.${typeKey(type)}`, { type }),
      range: shiftLabel(meta.month, meta.toMonth, lang),
      line,
      amount: signedText(lang, meta.before),
      newAmount: signedText(lang, meta.after),
    });
  }
  const action = meta.action ?? "modify";
  const amountText =
    action === "add"
      ? signedText(lang, meta.after)
      : action === "modify"
        ? `${signedText(lang, meta.before)} → ${signedText(lang, meta.after)}`
        : signedText(lang, meta.before);
  return t(`edit.summary.movement.${action}`, { type, line, month, amount: amountText, scope });
}

function assertForecast(month: IsoMonth, closingMonth: IsoMonth, lang: Lang) {
  if (isActualMonth(month, closingMonth)) {
    const f = mrrFormat(lang);
    throw new MovementOperationError(
      mrrT(lang)("edit.errors.actualMonth", { month: f.month(month, true), closing: f.month(closingMonth) }),
    );
  }
}

function resolveLine(ctx: EditContext, lineId: string | null, draft: NewLineDraft | undefined, lang: Lang) {
  const t = mrrT(lang);
  if (lineId) {
    const line = ctx.lines.find((candidate) => candidate.id === lineId);
    if (!line) throw new MovementOperationError(t("edit.errors.lineNotFound"));
    return { line, created: null as NewLine | null };
  }
  if (!draft) throw new MovementOperationError(t("edit.errors.pickLine"));
  const client = draft.client.trim();
  const projectCode = draft.projectCode.trim();
  const product = draft.product.trim();
  if (!client || !projectCode || !product) {
    throw new MovementOperationError(t("edit.errors.identityRequired"));
  }
  const key = identityKey({ client, projectCode, product });
  if (ctx.lines.some((candidate) => identityKey(candidate) === key)) {
    throw new MovementOperationError(t("edit.errors.lineExists"));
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

function valuePatch(before: MrrLine, after: MrrLine, months: IsoMonth[], closingMonth: IsoMonth, lang: Lang) {
  const changes: { lineId: string; month: IsoMonth; amount: string }[] = [];
  for (const month of months) {
    if (new D(before.values[month] ?? "0").eq(new D(after.values[month] ?? "0"))) continue;
    if (isActualMonth(month, closingMonth)) {
      throw new MovementOperationError(mrrT(lang)("edit.errors.wouldChangeActual"));
    }
    changes.push({ lineId: after.id, month, amount: after.values[month] ?? "0" });
  }
  return changes;
}

/** Montant saisi : vide → null ; illisible → erreur d'édition localisée. */
function parseEditAmount(value: unknown, lang: Lang): Dec | null {
  try {
    return parseAmount(value);
  } catch {
    throw new MovementOperationError(mrrT(lang)("edit.errors.invalidAmount", { value: String(value) }));
  }
}

export function planEdit(ctx: EditContext, request: EditRequest): EditPlan {
  const lang = ctx.lang ?? "fr";
  const t = mrrT(lang);
  const f = mrrFormat(lang);
  if (request.kind === "attributes") {
    const line = ctx.lines.find((candidate) => candidate.id === request.lineId);
    if (!line) throw new MovementOperationError(t("edit.errors.lineNotFoundShort"));
    const identityChanged =
      (request.update.client !== undefined && request.update.client !== line.client) ||
      (request.update.projectCode !== undefined && request.update.projectCode !== line.projectCode) ||
      (request.update.product !== undefined && request.update.product !== line.product);
    if (identityChanged && Object.keys(line.values).some((m) => isActualMonth(m, ctx.closingMonth))) {
      throw new MovementOperationError(t("edit.errors.identityLocked"));
    }
    const updated: MrrLine = {
      ...line,
      ...Object.fromEntries(Object.entries(request.update).filter(([, v]) => v !== undefined)),
    };
    if (identityChanged) {
      const key = identityKey(updated);
      if (ctx.lines.some((c) => c.id !== line.id && identityKey(c) === key)) {
        throw new MovementOperationError(t("edit.errors.identityTaken"));
      }
    }
    const meta: EditPlan["meta"] = { kind: "attributes", identity: identityOf(updated) };
    return {
      patch: { lines: { update: [{ id: line.id, ...request.update }] } },
      afterLines: ctx.lines.map((c) => (c.id === line.id ? updated : c)),
      changedLineIds: [line.id],
      notes: [],
      summary: editSummary(meta, lang),
      meta,
    };
  }
  if (request.kind === "delete-line") {
    const line = ctx.lines.find((candidate) => candidate.id === request.lineId);
    if (!line) throw new MovementOperationError(t("edit.errors.lineNotFoundShort"));
    if (Object.keys(line.values).some((m) => isActualMonth(m, ctx.closingMonth))) {
      throw new MovementOperationError(t("edit.errors.lineHasActuals"));
    }
    const meta: EditPlan["meta"] = { kind: "delete-line", identity: identityOf(line) };
    return {
      patch: { lines: { delete: [line.id] } },
      afterLines: ctx.lines.filter((c) => c.id !== line.id),
      changedLineIds: [line.id],
      notes: [],
      summary: editSummary(meta, lang),
      meta,
    };
  }

  assertForecast(request.month, ctx.closingMonth, lang);
  const isShift = request.kind === "movement" && request.action === "shift";
  if (request.scope === "period" && !isShift) {
    if (!request.endMonth) throw new MovementOperationError(t("edit.errors.pickEndMonth"));
    assertForecast(request.endMonth, ctx.closingMonth, lang);
  }
  const { line, created } = resolveLine(ctx, request.lineId, request.newLine, lang);
  const allMonths = horizonMonths(ctx.horizon);
  const monthIdx = allMonths.indexOf(request.month);
  if (monthIdx < 1) throw new MovementOperationError(t("edit.errors.outOfHorizonShort"));
  // Un décalage porte toujours « jusqu'à la fin de l'horizon » (le niveau final persiste).
  const endMonth =
    request.scope === "future" || isShift
      ? ctx.horizon.end
      : request.scope === "month"
        ? request.month
        : (request.endMonth ?? request.month);
  if (endMonth < request.month) throw new MovementOperationError(t("edit.errors.invalidScope"));
  const universe = created ? [...ctx.lines, line] : ctx.lines;
  const codeKey = codeKeyOf(line.projectCode);
  const codeLines = universe.filter((candidate) => codeKeyOf(candidate.projectCode) === codeKey);
  const beforeCode = computeScenario(codeLines, ctx.horizon, ctx.closingMonth).codes[0];
  const oldType = beforeCode.types[monthIdx];
  const oldDelta = beforeCode.delta[monthIdx];
  const codeLabel = line.projectCode;

  /** Ajustements de niveau de MRR par ligne : (delta, plage de mois). Plusieurs plages possibles par ligne. */
  const adjustments = new Map<string, { delta: Dec; from: IsoMonth; to: IsoMonth }[]>();
  const adjust = (lineId: string, delta: Dec, from: IsoMonth = request.month, to: IsoMonth = endMonth) => {
    adjustments.set(lineId, [...(adjustments.get(lineId) ?? []), { delta, from, to }]);
  };

  /** Applique les ajustements au MRR d'une ligne (net par mois, jamais sous zéro). */
  const adjusted = (target: MrrLine): MrrLine => {
    const net = new Map<IsoMonth, Dec>();
    for (const part of adjustments.get(target.id) ?? []) {
      for (const month of monthRange(part.from, part.to)) {
        net.set(month, (net.get(month) ?? ZERO).plus(part.delta));
      }
    }
    const values = { ...target.values };
    for (const [month, delta] of net) {
      const next = new D(values[month] ?? "0").plus(delta);
      // Un niveau négatif (avoir) n'est pas refusé : l'aperçu le signale en avertissement.
      if (next.eq(0)) delete values[month];
      else values[month] = next.toFixed(2);
    }
    return { ...target, values };
  };

  let notes: string[] = [];
  let meta: EditPlan["meta"];
  let expected: { type: MovementType; amount: Dec } | null = null;
  let toIdx = -1;
  /** `shift` : montant du mouvement au mois d'arrivée (le montant actuel si le montant ne change pas). */
  let shiftAmount: Dec = oldDelta;
  if (request.kind === "movement" && request.action === "shift") {
    const toMonth = request.toMonth;
    if (!toMonth) throw new MovementOperationError(t("edit.errors.pickToMonth"));
    if (toMonth === request.month) {
      throw new MovementOperationError(t("edit.errors.shiftSameMonth"));
    }
    assertForecast(toMonth, ctx.closingMonth, lang);
    toIdx = allMonths.indexOf(toMonth);
    if (toIdx < 1) {
      throw new MovementOperationError(
        t("edit.errors.shiftOutOfHorizon", {
          month: f.month(toMonth, true),
          start: f.month(ctx.horizon.start),
          end: f.month(ctx.horizon.end),
        }),
      );
    }
    if (oldDelta.eq(0) || !isMovementClass(oldType)) {
      throw new MovementOperationError(t("edit.errors.shiftNoMovement"));
    }
    // Montant optionnel : décalage ET nouveau montant dans la même édition.
    const requested = parseEditAmount(request.amount, lang);
    if (requested !== null) {
      if (requested.eq(0)) throw new MovementOperationError(t("edit.errors.amountNonZero"));
      const positive = movementSign(oldType as MovementType) === 1;
      if ((positive && requested.lt(0)) || (!positive && requested.gt(0))) {
        throw new MovementOperationError(t("edit.errors.signRule"));
      }
      shiftAmount = requested;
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
      if (later) adjust(member.id, d.neg(), request.month, addMonths(toMonth, -1));
      else adjust(member.id, d, toMonth, addMonths(request.month, -1));
    }
    // Nouveau montant : la ligne choisie porte l'écart de montant du mois d'arrivée à la fin de l'horizon
    // (même règle que la modification d'un montant, portée « jusqu'à la fin de l'horizon »).
    if (!shiftAmount.eq(oldDelta)) adjust(line.id, shiftAmount.minus(oldDelta), toMonth, ctx.horizon.end);
    expected = { type: oldType as MovementType, amount: shiftAmount };
  }
  if (request.kind === "movement") {
    const amount = parseEditAmount(request.amount, lang);
    if (request.action === "shift") {
      // Écarts de lignes et plages déjà calculés ci-dessus.
    } else if (request.action === "cancel") {
      // Annuler le mouvement du code = annuler l'écart de chaque ligne du code ce mois-là.
      if (oldDelta.eq(0) || !isMovementClass(oldType)) {
        throw new MovementOperationError(t("edit.errors.noMovementAtMonth"));
      }
      for (const member of codeLines) {
        const d = new D(member.values[request.month] ?? "0").minus(
          new D(member.values[addMonths(request.month, -1)] ?? "0"),
        );
        if (!d.eq(0)) adjust(member.id, d.neg());
      }
    } else {
      if (amount === null || amount.eq(0)) {
        throw new MovementOperationError(t("edit.errors.amountNonZeroDelete"));
      }
      if (request.action === "add") {
        const positive = movementSign(request.type) === 1;
        if ((positive && amount.lt(0)) || (!positive && amount.gt(0))) {
          throw new MovementOperationError(t("edit.errors.signRule"));
        }
        adjust(line.id, amount);
        expected = { type: request.type, amount };
      } else {
        if (oldDelta.eq(0) || !isMovementClass(oldType)) {
          throw new MovementOperationError(t("edit.errors.noMovementAtMonth"));
        }
        adjust(line.id, amount.minus(oldDelta));
        expected = { type: oldType, amount };
      }
    }
    if (request.action === "shift") {
      const toMonth = request.toMonth as IsoMonth;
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
        after: shiftAmount.toFixed(2),
      };
    } else {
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
    const target = parseEditAmount(request.value, lang);
    if (target === null) throw new MovementOperationError(t("edit.errors.levelRequired"));
    const current = new D(line.values[request.month] ?? "0");
    adjust(line.id, target.minus(current));
    const before = line.values[request.month] ?? "0";
    if (request.scope === "month") {
      notes.push(t("edit.notes.compensating"));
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
  const afterUniverse = universe.map((member) => (adjustments.has(member.id) ? adjusted(member) : member));
  const afterCode = computeScenario(
    afterUniverse.filter((member) => codeKeyOf(member.projectCode) === codeKey),
    ctx.horizon,
    ctx.closingMonth,
  ).codes[0];
  // Mois devenus négatifs par cette édition (avoir ?) : avertissement, jamais un refus.
  const negativeMonths = new Set<IsoMonth>();
  for (const member of afterUniverse) {
    if (!adjustments.has(member.id) || isNegativeAllowedCustomer(member.client)) continue;
    for (const [month, value] of Object.entries(member.values)) {
      const was = new D(universe.find((l) => l.id === member.id)?.values[month] ?? "0");
      if (new D(value).lt(0) && !was.eq(new D(value))) negativeMonths.add(month);
    }
  }
  if (negativeMonths.size) {
    const sorted = [...negativeMonths].sort();
    notes.push(
      sorted.length > 3
        ? t("edit.notes.negativeMrrRange", {
            from: f.month(sorted[0]),
            to: f.month(sorted[sorted.length - 1]),
            count: sorted.length,
          })
        : t("edit.notes.negativeMrr", { months: sorted.map((m) => f.month(m)).join(", ") }),
    );
  }
  const newType = afterCode.types[monthIdx];
  const newDelta = afterCode.delta[monthIdx];
  const explain = (type: typeof newType, month: IsoMonth, tense: "will" | "is") =>
    explainClass(type, month, afterCode.firstPeriod, codeLabel, lang, tense);
  // Classification DAX : elle fait foi, l'aperçu signale tout écart avec l'intention de l'utilisateur.
  if (request.kind === "movement" && request.action !== "cancel" && request.action !== "shift" && expected) {
    if (newType !== expected.type || !newDelta.eq(expected.amount)) {
      notes.push(
        t("edit.notes.reclassified", {
          month: f.month(request.month),
          explain: explain(newType, request.month, "will"),
          amountNote: newDelta.eq(expected.amount)
            ? ""
            : t("edit.notes.codeAmount", { amount: signedMoney(lang, newDelta) }),
        }),
      );
    }
    if (isMovementClass(newType)) meta.type = newType;
  } else if (request.kind === "level" && !newDelta.eq(oldDelta)) {
    notes.push(
      t("edit.notes.levelClass", {
        month: f.month(request.month),
        code: codeLabel,
        explain: explain(newType, request.month, "is"),
      }),
    );
  } else if (request.kind === "movement" && request.action === "shift") {
    const toMonth = request.toMonth as IsoMonth;
    const atFrom = isMovementClass(afterCode.types[monthIdx]) ? afterCode.delta[monthIdx] : ZERO;
    const atTo = afterCode.delta[toIdx];
    const toType = afterCode.types[toIdx];
    const priorTo = isMovementClass(beforeCode.types[toIdx]) ? beforeCode.delta[toIdx] : ZERO;
    notes.push(t("edit.notes.shiftLevels", { from: f.month(request.month), to: f.month(toMonth) }));
    if (!shiftAmount.eq(oldDelta)) {
      notes.push(
        t("edit.notes.shiftAmount", {
          month: f.month(toMonth),
          before: signedMoney(lang, oldDelta),
          after: signedMoney(lang, shiftAmount),
        }),
      );
    }
    if (!priorTo.eq(0)) {
      notes.push(
        t("edit.notes.shiftCollision", {
          month: f.month(toMonth, true),
          code: codeLabel,
          type: beforeCode.types[toIdx],
          prior: signedMoney(lang, priorTo),
          combined: signedMoney(lang, priorTo.plus(shiftAmount)),
        }),
      );
    }
    if (!atFrom.eq(0)) {
      notes.push(
        t("edit.notes.shiftOthersRemain", {
          month: f.month(request.month),
          amount: signedMoney(lang, atFrom),
        }),
      );
    }
    if (isMovementClass(toType)) {
      meta.toType = toType;
      if (toType !== oldType || !atTo.eq(priorTo.plus(shiftAmount))) {
        notes.push(
          t("edit.notes.shiftReclassified", {
            month: f.month(toMonth),
            explain: explain(toType, toMonth, "will"),
            amount: signedMoney(lang, atTo),
          }),
        );
      }
    } else {
      notes.push(
        t("edit.notes.levelClass", {
          month: f.month(toMonth),
          code: codeLabel,
          explain: explain(toType, toMonth, "will"),
        }),
      );
    }
    if (afterCode.firstPeriod !== beforeCode.firstPeriod) {
      const year = (m: IsoMonth | null) => (m ? m.slice(0, 4) : "—");
      notes.push(
        t("edit.notes.firstActivity", {
          code: codeLabel,
          from: f.month(beforeCode.firstPeriod),
          to: f.month(afterCode.firstPeriod),
          crossing: year(beforeCode.firstPeriod) !== year(afterCode.firstPeriod) ? "yes" : "no",
          fromYear: year(beforeCode.firstPeriod),
          toYear: year(afterCode.firstPeriod),
        }),
      );
    }
  } else if (request.kind === "movement" && request.action === "cancel" && !newDelta.eq(0)) {
    notes.push(t("edit.notes.othersRemain"));
  }
  const reclassified: string[] = [];
  for (let i = (toIdx < 0 ? monthIdx : Math.min(monthIdx, toIdx)) + 1; i < allMonths.length; i++) {
    if (toIdx >= 0 && (i === toIdx || i === monthIdx)) continue;
    if (beforeCode.types[i] !== afterCode.types[i]) {
      reclassified.push(`${f.month(allMonths[i])} : ${beforeCode.types[i]} → ${afterCode.types[i]}`);
    }
  }
  if (reclassified.length) {
    notes.push(
      t("edit.notes.reclassifiedLater", {
        list: `${reclassified.slice(0, 3).join(" ; ")}${reclassified.length > 3 ? " …" : ""}`,
      }),
    );
  }
  if (request.kind === "movement" && request.scope === "month" && !isShift) {
    notes.push(t("edit.notes.compensating"));
  }
  notes = [...new Set(notes)];
  const summary = editSummary(meta, lang);
  const values: NonNullable<MrrPatch["values"]> = [];
  for (const [index, member] of universe.entries()) {
    const after = afterUniverse[index];
    if (after === member) continue;
    values.push(...valuePatch(member, after, allMonths, ctx.closingMonth, lang));
  }
  if (values.length === 0 && !created) {
    throw new MovementOperationError(t("edit.errors.noChange"));
  }
  const patch: MrrPatch = { values };
  if (created) patch.lines = { create: [created] };
  const changedLineIds = [...adjustments.keys()];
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
