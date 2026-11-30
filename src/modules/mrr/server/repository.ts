import "server-only";
import { and, desc, eq, gt, inArray, lt, max, sql } from "drizzle-orm";
import type { IsoMonth } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import type { Db } from "@/lib/db";
import {
  auditLog,
  mrr,
  mrrChange,
  mrrLine,
  mrrNegativeAck,
  mrrPsRow,
  mrrScenario,
  mrrValue,
  mrrVersion,
} from "@/lib/db/schema";
import { versionToContent } from "../engine/content";
import { type ControlResult, checkVersion } from "../engine/controls";
import type { EditMeta } from "../engine/edit";
import { extendHorizonWithCarryOver, HorizonError, planLastYearRemoval } from "../engine/horizon";
import {
  isActualMonth,
  isTempId,
  type MrrContent,
  type MrrLine,
  type MrrPatch,
  type PsRow,
  type Scenario,
  type VersionData,
  type VersionMeta,
  type VersionStatus,
} from "../engine/model";
import { listNegatives, type NegativeAck } from "../engine/negatives";
import { isFrequency, type MovementType, vatString } from "../engine/schema";
import { type Lang, mrrT } from "../i18n";
import type { JournalMsg } from "../journal-text";

/**
 * Persistance du module MRR (Neon / PGlite) : versions, contenu, journal.
 *
 * Toute écriture passe par une transaction et vérifie la `revision` attendue
 * (verrouillage optimiste). Une version VALIDATED n'est jamais modifiée : la
 * première modification crée un brouillon copié depuis elle.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export class MrrError extends Error {
  constructor(
    message: string,
    readonly code: "CONFLICT" | "LOCKED" | "NOT_FOUND" | "INVALID" | "VALIDATION" = "INVALID",
    readonly details: ControlResult[] = [],
  ) {
    super(message);
    this.name = "MrrError";
  }
}

/** Erreur du dépôt dans la langue demandée (clé `repo.err.<clé>`) ; le français reste la langue par défaut. */
function fail(
  lang: Lang | undefined,
  key: string,
  params: Record<string, string | number> = {},
  code: MrrError["code"] = "INVALID",
  details: ControlResult[] = [],
): MrrError {
  return new MrrError(mrrT(lang ?? "fr")(`repo.err.${key}`, params), code, details);
}

export type MrrSummary = {
  id: string;
  closingMonth: IsoMonth;
  createdAt: string;
  createdBy: string;
  versions: VersionMeta[];
};

/** Ligne de la liste des versions : méta, clôture effective et indicateurs clés. */
export type VersionListItem = VersionMeta & {
  closingMonth: IsoMonth;
  horizon: { start: IsoMonth; end: IsoMonth };
  scenarioCount: number;
  lineCount: number;
  /** MRR au mois de clôture et à la fin de l'exercice de clôture (premier scénario), en chaîne décimale. */
  closingMrr: string;
  yearEndMrr: string;
  yearEndMonth: IsoMonth;
};

export type ChangeEntry = {
  id: string;
  at: string;
  actor: string;
  kind: string;
  summary: string;
  versionId: string | null;
  versionNumber: number | null;
  /** Message structuré du journal (`detail.msg`), rendu par `journalText` ; null pour les anciennes entrées. */
  msg: JournalMsg | null;
  /** Métadonnées d'une édition (`detail.meta`) pour `mrr.edit` / `mrr.undo`. */
  meta: EditMeta | null;
};

const VALUE_BATCH = 4000;
const LINE_BATCH = 1500;

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toMeta(row: typeof mrrVersion.$inferSelect): VersionMeta {
  return {
    id: row.id,
    mrrId: row.mrrId,
    number: row.number,
    status: row.status as VersionStatus,
    revision: row.revision,
    parentVersionId: row.parentVersionId,
    origin: row.origin,
    note: row.note,
    label: row.label,
    actualsSource: row.actualsSource as VersionMeta["actualsSource"],
    actualsSyncedAt: iso(row.actualsSyncedAt),
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
    validatedAt: iso(row.validatedAt),
    validatedBy: row.validatedBy,
  };
}

function vat(value: string | null): "0" | "20" | null {
  if (value === null) return null;
  return new D(value).eq(0) ? "0" : "20";
}

function amountString(value: string): string {
  return new D(value).toFixed(2);
}

async function chunks<T>(items: T[], size: number, run: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += size) await run(items.slice(i, i + size));
}

// ——— Lecture ———

export async function listMrrs(db: Executor): Promise<MrrSummary[]> {
  const mrrs = await db.select().from(mrr).orderBy(desc(mrr.closingMonth));
  const versions = await db.select().from(mrrVersion).orderBy(desc(mrrVersion.number));
  return mrrs.map((row) => ({
    id: row.id,
    closingMonth: row.closingMonth,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    versions: versions.filter((v) => v.mrrId === row.id).map(toMeta),
  }));
}

export async function getVersionMeta(db: Executor, versionId: string) {
  const [row] = await db.select().from(mrrVersion).where(eq(mrrVersion.id, versionId));
  if (!row) return null;
  const [owner] = await db.select().from(mrr).where(eq(mrr.id, row.mrrId));
  return {
    meta: toMeta(row),
    closingMonth: row.closingMonth ?? owner.closingMonth,
    horizon: { start: row.horizonStart, end: row.horizonEnd },
  };
}

export async function loadVersion(db: Executor, versionId: string): Promise<VersionData | null> {
  const head = await getVersionMeta(db, versionId);
  if (!head) return null;
  const scenarioRows = await db
    .select()
    .from(mrrScenario)
    .where(eq(mrrScenario.versionId, versionId))
    .orderBy(mrrScenario.position);
  const lineRows = await db
    .select()
    .from(mrrLine)
    .where(eq(mrrLine.versionId, versionId))
    .orderBy(mrrLine.position);
  const valueRows = await db
    .select({ lineId: mrrValue.lineId, month: mrrValue.month, amount: mrrValue.amount })
    .from(mrrValue)
    .where(eq(mrrValue.versionId, versionId));
  const psRows = await db.select().from(mrrPsRow).where(eq(mrrPsRow.versionId, versionId));
  const values = new Map<string, Record<string, string>>();
  for (const row of valueRows) {
    const record = values.get(row.lineId) ?? {};
    record[row.month] = amountString(row.amount);
    values.set(row.lineId, record);
  }
  const scenarios: Scenario[] = scenarioRows.map((row) => ({
    id: row.id,
    code: row.code,
    label: row.label,
    position: row.position,
  }));
  const lines: MrrLine[] = lineRows.map((row) => ({
    id: row.id,
    scenarioId: row.scenarioId,
    client: row.client,
    projectCode: row.projectCode,
    projectName: row.projectName,
    product: row.product,
    startDate: row.startDate,
    frequency: isFrequency(row.frequency) ? row.frequency : "Monthly",
    vatPercent: vat(row.vatPercent),
    origin: row.origin as MrrLine["origin"],
    position: row.position,
    values: values.get(row.id) ?? {},
  }));
  const ps: PsRow[] = psRows
    .map((row) => ({
      id: row.id,
      scenarioId: row.scenarioId,
      client: row.client,
      projectCode: row.projectCode,
      projectName: row.projectName,
      product: row.product,
      month: row.month,
      amount: amountString(row.amount),
      vatPercent: vat(row.vatPercent),
      source: row.source as PsRow["source"],
      sourceSheet: row.sourceSheet,
      sourceCell: row.sourceCell,
    }))
    .sort((a, b) =>
      a.month === b.month ? a.client.localeCompare(b.client, "fr") : a.month < b.month ? -1 : 1,
    );
  return { version: head.meta, closingMonth: head.closingMonth, horizon: head.horizon, scenarios, lines, ps };
}

export async function listChanges(db: Executor, mrrId: string, limit = 300): Promise<ChangeEntry[]> {
  const rows = await db
    .select()
    .from(mrrChange)
    .where(eq(mrrChange.mrrId, mrrId))
    .orderBy(desc(mrrChange.at))
    .limit(limit);
  return rows.map((row) => {
    const detail = row.detail as { msg?: JournalMsg | null; meta?: EditMeta | null } | null;
    return {
      id: row.id,
      at: row.at.toISOString(),
      actor: row.actor,
      kind: row.kind,
      summary: row.summary,
      versionId: row.versionId,
      versionNumber: row.versionNumber,
      msg: detail?.msg ?? null,
      meta: detail?.meta ?? null,
    };
  });
}

// ——— MRR négatif : confirmations « avoir » ———

function toAck(row: typeof mrrNegativeAck.$inferSelect): NegativeAck {
  return {
    id: row.id,
    scenarioCode: row.scenarioCode,
    client: row.client,
    projectCode: row.projectCode,
    product: row.product,
    month: row.month,
    amount: amountString(row.amount),
    note: row.note,
    confirmedBy: row.confirmedBy,
    confirmedAt: row.confirmedAt.toISOString(),
  };
}

export async function loadNegativeAcks(db: Executor, versionId: string): Promise<NegativeAck[]> {
  const rows = await db.select().from(mrrNegativeAck).where(eq(mrrNegativeAck.versionId, versionId));
  return rows.map(toAck);
}

/**
 * Copie vers la nouvelle version les confirmations encore valables (même cellule négative, même montant) ;
 * une entrée de journal en garde la trace. Les confirmations caduques ne sont pas reportées.
 */
async function carryOverNegativeAcks(
  tx: Executor,
  source: VersionData,
  newVersionId: string,
  newNumber: number,
  actor: string,
) {
  const acks = await loadNegativeAcks(tx, source.version.id);
  if (acks.length === 0) return;
  const valid = listNegatives(source, acks).filter((item) => item.ack);
  if (valid.length === 0) return;
  await tx.insert(mrrNegativeAck).values(
    valid.map((item) => {
      const ack = item.ack as NegativeAck;
      return {
        versionId: newVersionId,
        scenarioCode: ack.scenarioCode,
        client: ack.client,
        projectCode: ack.projectCode,
        product: ack.product,
        month: ack.month,
        amount: ack.amount,
        note: ack.note,
        confirmedBy: ack.confirmedBy,
        confirmedAt: new Date(ack.confirmedAt),
      };
    }),
  );
  await journal(tx, {
    mrrId: source.version.mrrId,
    versionId: newVersionId,
    versionNumber: newNumber,
    actor,
    kind: "negative.carry",
    summary: `${valid.length} confirmation(s) d'avoir reportée(s) depuis la version v${source.version.number}`,
    detail: {
      from: source.version.number,
      items: valid.map((item) => ({
        scenario: item.scenarioCode,
        client: item.client,
        projectCode: item.projectCode,
        product: item.product,
        month: item.month,
        amount: item.amount,
      })),
    },
    msg: {
      code: "negative.carry",
      params: { count: valid.length, from: String(source.version.number) },
    },
  });
}

/**
 * Confirme (`confirm: true`) ou retire la confirmation (`false`) de cellules négatives d'un brouillon.
 * `cells` : clés d'identité (`negativeKey`) ; seules les cellules actuellement négatives sont prises en compte.
 */
export async function setNegativeAcks(
  db: Db,
  input: {
    versionId: string;
    cells: string[];
    confirm: boolean;
    note?: string | null;
    actor: string;
    lang?: Lang;
  },
): Promise<{ changed: number }> {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const data = await loadVersion(tx, input.versionId);
    if (!data) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (data.version.status !== "DRAFT") throw fail(lang, "negativeAckLocked", {}, "LOCKED");
    const wanted = new Set(input.cells);
    const note = input.note?.trim() || null;
    const items = listNegatives(data, await loadNegativeAcks(tx, data.version.id)).filter((item) =>
      wanted.has(item.key),
    );
    const targets = items.filter((item) => (input.confirm ? !item.ack : item.ack));
    if (targets.length === 0) return { changed: 0 };
    for (const item of targets) {
      await tx
        .delete(mrrNegativeAck)
        .where(
          and(
            eq(mrrNegativeAck.versionId, data.version.id),
            eq(mrrNegativeAck.scenarioCode, item.scenarioCode),
            eq(mrrNegativeAck.client, item.client),
            eq(mrrNegativeAck.projectCode, item.projectCode),
            eq(mrrNegativeAck.product, item.product),
            eq(mrrNegativeAck.month, item.month),
          ),
        );
      if (input.confirm) {
        await tx.insert(mrrNegativeAck).values({
          versionId: data.version.id,
          scenarioCode: item.scenarioCode,
          client: item.client,
          projectCode: item.projectCode,
          product: item.product,
          month: item.month,
          amount: item.amount,
          note,
          confirmedBy: input.actor,
        });
      }
    }
    const first = targets[0];
    const params: Record<string, string | number> = {
      count: targets.length,
      client: first.client,
      code: first.projectCode,
      product: first.product,
      month: first.month,
      amount: first.amount,
    };
    await journal(tx, {
      mrrId: data.version.mrrId,
      versionId: data.version.id,
      versionNumber: data.version.number,
      actor: input.actor,
      kind: input.confirm ? "negative.confirm" : "negative.unconfirm",
      summary: `${input.confirm ? "Avoir confirmé" : "Confirmation d'avoir retirée"} : ${targets.length} MRR négatif(s)`,
      detail: {
        note,
        items: targets.map((item) => ({
          scenario: item.scenarioCode,
          client: item.client,
          projectCode: item.projectCode,
          product: item.product,
          month: item.month,
          amount: item.amount,
        })),
      },
      msg: {
        code: `${input.confirm ? "negative.confirm" : "negative.unconfirm"}${targets.length > 1 ? "Many" : "One"}`,
        // Les paramètres `…Month` / `…Money` sont mis en forme par `journalText`.
        params: {
          count: params.count,
          client: params.client,
          code: params.code,
          product: params.product,
          itemMonth: params.month,
          itemMoney: params.amount,
          scenario: first.scenarioCode,
          note: note ?? "",
        },
      },
    });
    return { changed: targets.length };
  });
}

// ——— Écriture du contenu ———

type ContentIds = {
  scenarios: Map<string, string>;
  lines: string[];
  ps: string[];
};

/** Insère scénarios, lignes, valeurs et PS ; renvoie la correspondance clé → identifiant. */
async function insertContent(
  tx: Executor,
  versionId: string,
  content: MrrContent,
  lang?: Lang,
): Promise<ContentIds> {
  const scenarios = new Map<string, string>();
  for (const [position, scenario] of content.scenarios.entries()) {
    const [row] = await tx
      .insert(mrrScenario)
      .values({ versionId, code: scenario.code, label: scenario.label, position })
      .returning({ id: mrrScenario.id });
    scenarios.set(scenario.key, row.id);
  }
  const lineIds: string[] = [];
  const positions = new Map<string, number>();
  await chunks(content.lines, LINE_BATCH, async (chunk) => {
    const rows = await tx
      .insert(mrrLine)
      .values(
        chunk.map((line) => {
          const scenarioId = scenarios.get(line.scenarioKey);
          if (!scenarioId) throw fail(lang, "unknownScenarioLine", { client: line.client });
          const position = positions.get(scenarioId) ?? 0;
          positions.set(scenarioId, position + 1);
          return {
            versionId,
            scenarioId,
            client: line.client,
            projectCode: line.projectCode,
            projectName: line.projectName?.trim() || null,
            product: line.product,
            startDate: line.startDate || null,
            frequency: line.frequency,
            vatPercent: line.vatPercent,
            origin: line.origin,
            position,
          };
        }),
      )
      .returning({ id: mrrLine.id });
    lineIds.push(...rows.map((row) => row.id));
  });
  const values = content.lines.flatMap((line, index) =>
    Object.entries(line.values)
      .filter(
        ([month, amount]) =>
          month >= content.horizon.start && month <= content.horizon.end && !new D(amount).eq(0),
      )
      .map(([month, amount]) => ({
        lineId: lineIds[index],
        versionId,
        month,
        amount: new D(amount).toFixed(2),
      })),
  );
  await chunks(values, VALUE_BATCH, (chunk) => tx.insert(mrrValue).values(chunk));
  const ps = content.ps.map((row) => {
    const scenarioId = scenarios.get(row.scenarioKey);
    if (!scenarioId) throw fail(lang, "unknownScenarioPs", { client: row.client });
    return {
      versionId,
      scenarioId,
      client: row.client,
      projectCode: row.projectCode,
      projectName: row.projectName?.trim() || null,
      product: row.product,
      month: row.month,
      amount: new D(row.amount).toFixed(2),
      vatPercent: row.vatPercent,
      source: row.source,
      sourceSheet: row.sourceSheet,
      sourceCell: row.sourceCell,
    };
  });
  const psIds: string[] = [];
  await chunks(ps, LINE_BATCH, async (chunk) => {
    const rows = await tx.insert(mrrPsRow).values(chunk).returning({ id: mrrPsRow.id });
    psIds.push(...rows.map((row) => row.id));
  });
  return { scenarios, lines: lineIds, ps: psIds };
}

async function journal(
  tx: Executor,
  entry: {
    mrrId: string;
    versionId: string | null;
    versionNumber: number | null;
    actor: string;
    kind: string;
    summary: string;
    detail?: unknown;
    /** Message structuré (code `journal.<code>` + paramètres), fusionné dans `detail.msg`. */
    msg?: JournalMsg | null;
  },
) {
  const { msg, detail, ...rest } = entry;
  const base = detail ?? null;
  const merged = msg
    ? base !== null && typeof base === "object" && !Array.isArray(base)
      ? { ...base, msg }
      : { value: base, msg }
    : base;
  await tx.insert(mrrChange).values({ ...rest, detail: merged });
}

function checkContent(content: MrrContent, lang?: Lang) {
  if (!/^\d{4}-\d{2}$/.test(content.horizon.start) || !/^\d{4}-\d{2}$/.test(content.horizon.end)) {
    throw fail(lang, "badHorizon");
  }
  if (content.horizon.end < content.horizon.start) throw fail(lang, "badHorizon");
  if (content.scenarios.length === 0) throw fail(lang, "needScenario");
}

async function nextNumber(tx: Executor, mrrId: string): Promise<number> {
  const [row] = await tx
    .select({ value: max(mrrVersion.number) })
    .from(mrrVersion)
    .where(eq(mrrVersion.mrrId, mrrId));
  return (row?.value ?? 0) + 1;
}

/** Dernière famille créée pour ce mois de clôture (ses versions v1, v2… s'y ajoutent). */
export async function findMrrByClosing(db: Executor, closingMonth: IsoMonth) {
  const [row] = await db
    .select()
    .from(mrr)
    .where(eq(mrr.closingMonth, closingMonth))
    .orderBy(desc(mrr.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Crée une version brouillon pour un mois de clôture. Si une famille existe déjà pour
 * ce mois, la version s'y ajoute (v2, v3…) : plus d'erreur d'unicité, plusieurs
 * brouillons peuvent coexister. Sinon la famille est créée (v1).
 */
export async function createMrr(
  db: Db,
  input: {
    closingMonth: IsoMonth;
    content: MrrContent;
    origin: string;
    actualsSource: VersionMeta["actualsSource"];
    actor: string;
    summary: string;
    label?: string | null;
    detail?: unknown;
    /** Message structuré du journal (`journal.<code>`), en plus du résumé français. */
    msg?: JournalMsg | null;
    lang?: Lang;
  },
): Promise<{ mrrId: string; versionId: string; number: number }> {
  const lang = input.lang;
  checkContent(input.content, lang);
  if (!/^\d{4}-\d{2}$/.test(input.closingMonth)) throw fail(lang, "badClosing");
  return db.transaction(async (tx) => {
    let owner = await findMrrByClosing(tx, input.closingMonth);
    if (!owner) {
      [owner] = await tx
        .insert(mrr)
        .values({ closingMonth: input.closingMonth, createdBy: input.actor })
        .returning();
    }
    const number = await nextNumber(tx, owner.id);
    const [version] = await tx
      .insert(mrrVersion)
      .values({
        mrrId: owner.id,
        number,
        status: "DRAFT",
        closingMonth: input.closingMonth,
        label: input.label?.trim() || null,
        origin: input.origin,
        horizonStart: input.content.horizon.start,
        horizonEnd: input.content.horizon.end,
        actualsSource: input.actualsSource,
        actualsSyncedAt: input.actualsSource === "fact_revenue" ? new Date() : null,
        createdBy: input.actor,
        updatedBy: input.actor,
      })
      .returning();
    await insertContent(tx, version.id, input.content, lang);
    await journal(tx, {
      mrrId: owner.id,
      versionId: version.id,
      versionNumber: number,
      actor: input.actor,
      kind: "mrr.create",
      summary: input.summary,
      detail: input.detail,
      msg: input.msg,
    });
    await tx.insert(auditLog).values({
      actor: input.actor,
      module: "mrr",
      action: "create",
      entity: "mrr",
      entityId: owner.id,
      after: { closingMonth: input.closingMonth, versionId: version.id, number, origin: input.origin },
    });
    return { mrrId: owner.id, versionId: version.id, number };
  });
}

/**
 * Remplace le contenu d'un brouillon (import, actualisation des mois réels, changement
 * de clôture) en conservant son numéro. Les identifiants de lignes sont régénérés.
 */
export async function replaceDraftContent(
  db: Db,
  input: {
    versionId: string;
    expectedRevision?: number | null;
    content: MrrContent;
    origin: string;
    actualsSource: VersionMeta["actualsSource"];
    /** Nouvelle clôture du brouillon (inchangée si absente). */
    closingMonth?: IsoMonth;
    actor: string;
    kind: string;
    summary: string;
    detail?: unknown;
    msg?: JournalMsg | null;
    lang?: Lang;
  },
): Promise<{ versionId: string; revision: number; number: number }> {
  const lang = input.lang;
  checkContent(input.content, lang);
  return db.transaction(async (tx) => {
    const [draft] = await tx.select().from(mrrVersion).where(eq(mrrVersion.id, input.versionId));
    if (!draft) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (draft.status !== "DRAFT") throw fail(lang, "frozen", {}, "LOCKED");
    if (
      input.expectedRevision !== undefined &&
      input.expectedRevision !== null &&
      draft.revision !== input.expectedRevision
    ) {
      throw fail(lang, "conflictDraft", {}, "CONFLICT");
    }
    await tx.delete(mrrScenario).where(eq(mrrScenario.versionId, draft.id));
    const [updated] = await tx
      .update(mrrVersion)
      .set({
        revision: draft.revision + 1,
        origin: input.origin,
        horizonStart: input.content.horizon.start,
        horizonEnd: input.content.horizon.end,
        actualsSource: input.actualsSource,
        actualsSyncedAt: input.actualsSource === "fact_revenue" ? new Date() : draft.actualsSyncedAt,
        ...(input.closingMonth ? { closingMonth: input.closingMonth } : {}),
        updatedAt: new Date(),
        updatedBy: input.actor,
      })
      .where(and(eq(mrrVersion.id, draft.id), eq(mrrVersion.revision, draft.revision)))
      .returning();
    if (!updated) throw fail(lang, "conflictDraft", {}, "CONFLICT");
    await insertContent(tx, draft.id, input.content, lang);
    await journal(tx, {
      mrrId: draft.mrrId,
      versionId: draft.id,
      versionNumber: draft.number,
      actor: input.actor,
      kind: input.kind,
      summary: input.summary,
      detail: input.detail,
      msg: input.msg,
    });
    return { versionId: draft.id, revision: updated.revision, number: draft.number };
  });
}

/**
 * Ajoute une ou plusieurs années à l'horizon d'un brouillon (budget d'une année future) : report à plat
 * du dernier mois sur chaque ligne, PS non reportés (voir `engine/horizon.ts`). Les identifiants de lignes
 * sont conservés ; une seule écriture journalisée « Ajout de l'année 2028 (report de décembre 2027) ».
 */
export async function extendHorizon(
  db: Db,
  input: { versionId: string; revision: number; targetYear: number; actor: string; lang?: Lang },
): Promise<{ versionId: string; revision: number; addedMonths: IsoMonth[]; addedYears: number[] }> {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const data = await loadVersion(tx, input.versionId);
    if (!data) throw fail(lang, "notFound", {}, "NOT_FOUND");
    assertEditableDraft(data, input.revision, lang);
    let extension: ReturnType<typeof extendHorizonWithCarryOver>;
    try {
      extension = extendHorizonWithCarryOver(versionToContent(data), input.targetYear, lang);
    } catch (error) {
      if (error instanceof HorizonError) throw new MrrError(error.message);
      throw error;
    }
    const values = data.lines.flatMap((line, index) =>
      extension.addedMonths.flatMap((month) => {
        const amount = extension.content.lines[index].values[month];
        return amount ? [{ lineId: line.id, versionId: data.version.id, month, amount }] : [];
      }),
    );
    await chunks(values, VALUE_BATCH, (chunk) => tx.insert(mrrValue).values(chunk));
    const revision = await bumpDraft(tx, data, input.revision, input.actor, {
      horizonEnd: extension.horizon.end,
    });
    const years = extension.addedYears;
    const from = extension.sourceMonth;
    await journal(tx, {
      mrrId: data.version.mrrId,
      versionId: data.version.id,
      versionNumber: data.version.number,
      actor: input.actor,
      kind: "version.horizon",
      summary:
        years.length === 1
          ? `Ajout de l'année ${years[0]} (report de ${monthLong(from)})`
          : `Ajout des années ${years[0]} à ${years[years.length - 1]} (report de ${monthLong(from)})`,
      detail: {
        action: "add-years",
        from: data.horizon.end,
        to: extension.horizon.end,
        years,
        carriedLines: extension.carriedLines,
        values: values.length,
      },
      msg:
        years.length === 1
          ? { code: "version.horizonAdd", params: { year: String(years[0]), fromMonth: from } }
          : {
              code: "version.horizonAddRange",
              params: { first: String(years[0]), last: String(years[years.length - 1]), fromMonth: from },
            },
    });
    return { versionId: data.version.id, revision, addedMonths: extension.addedMonths, addedYears: years };
  });
}

/** Retire la dernière année de l'horizon d'un brouillon si elle est intacte (sinon refus expliqué). */
export async function removeLastHorizonYear(
  db: Db,
  input: { versionId: string; revision: number; actor: string; lang?: Lang },
): Promise<{ versionId: string; revision: number; year: number }> {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const data = await loadVersion(tx, input.versionId);
    if (!data) throw fail(lang, "notFound", {}, "NOT_FOUND");
    assertEditableDraft(data, input.revision, lang);
    const plan = planLastYearRemoval(versionToContent(data), data.closingMonth, lang);
    if (!plan.ok) throw new MrrError(plan.reason);
    await tx
      .delete(mrrValue)
      .where(and(eq(mrrValue.versionId, data.version.id), gt(mrrValue.month, plan.newEnd)));
    const revision = await bumpDraft(
      tx,
      data,
      input.revision,
      input.actor,
      { horizonEnd: plan.newEnd },
      lang,
    );
    await journal(tx, {
      mrrId: data.version.mrrId,
      versionId: data.version.id,
      versionNumber: data.version.number,
      actor: input.actor,
      kind: "version.horizon",
      summary: `Suppression de l'année ${plan.year} (intacte, report de décembre ${plan.year - 1})`,
      detail: { action: "remove-year", from: data.horizon.end, to: plan.newEnd, year: plan.year },
      msg: {
        code: "version.horizonRemove",
        params: { year: String(plan.year), previousYear: String(plan.year - 1) },
      },
    });
    return { versionId: data.version.id, revision, year: plan.year };
  });
}

function assertEditableDraft(data: VersionData, revision: number, lang?: Lang) {
  if (data.version.status !== "DRAFT") throw fail(lang, "frozenHorizon", {}, "LOCKED");
  if (data.version.revision !== revision) throw fail(lang, "conflictVersionTab", {}, "CONFLICT");
}

async function bumpDraft(
  tx: Tx,
  data: VersionData,
  revision: number,
  actor: string,
  set: Partial<typeof mrrVersion.$inferInsert>,
  lang?: Lang,
): Promise<number> {
  const [updated] = await tx
    .update(mrrVersion)
    .set({ ...set, revision: revision + 1, updatedAt: new Date(), updatedBy: actor })
    .where(
      and(
        eq(mrrVersion.id, data.version.id),
        eq(mrrVersion.revision, revision),
        eq(mrrVersion.status, "DRAFT"),
      ),
    )
    .returning();
  if (!updated) throw fail(lang, "conflictVersion", {}, "CONFLICT");
  return updated.revision;
}

const MONTH_NAMES = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

function monthLong(month: IsoMonth): string {
  return `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
}

/** Copie une version (quel que soit son statut) en un nouveau brouillon de la même famille. */
async function copyToDraft(
  tx: Tx,
  source: VersionData,
  actor: string,
  options: {
    label?: string | null;
    summary?: string;
    kind?: string;
    msg?: JournalMsg | null;
    lang?: Lang;
  } = {},
) {
  const number = await nextNumber(tx, source.version.mrrId);
  const [created] = await tx
    .insert(mrrVersion)
    .values({
      mrrId: source.version.mrrId,
      number,
      status: "DRAFT",
      parentVersionId: source.version.id,
      closingMonth: source.closingMonth,
      label: options.label?.trim() || null,
      origin: "copy",
      horizonStart: source.horizon.start,
      horizonEnd: source.horizon.end,
      actualsSource: source.version.actualsSource,
      actualsSyncedAt: source.version.actualsSyncedAt ? new Date(source.version.actualsSyncedAt) : null,
      createdBy: actor,
      updatedBy: actor,
    })
    .returning();
  const ids = await insertContent(tx, created.id, versionToContent(source), options.lang);
  const lineMap = new Map(source.lines.map((line, index) => [line.id, ids.lines[index]]));
  const psMap = new Map(source.ps.map((row, index) => [row.id, ids.ps[index]]));
  await carryOverNegativeAcks(tx, source, created.id, number, actor);
  await journal(tx, {
    mrrId: source.version.mrrId,
    versionId: created.id,
    versionNumber: number,
    actor,
    kind: options.kind ?? "version.draft",
    summary: options.summary ?? `Brouillon v${number} créé depuis la version v${source.version.number}`,
    msg:
      options.msg ??
      (options.summary
        ? null
        : { code: "version.draft", params: { number: String(number), from: String(source.version.number) } }),
  });
  return { version: created, scenarioMap: ids.scenarios, lineMap, psMap };
}

/** « Nouvelle version à partir de vN » ou « Dupliquer » : nouveau brouillon vN+1 copié depuis une version. */
export async function duplicateVersion(
  db: Db,
  input: { versionId: string; actor: string; label?: string | null; lang?: Lang },
): Promise<{ versionId: string; number: number }> {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const source = await loadVersion(tx, input.versionId);
    if (!source) throw fail(lang, "notFound", {}, "NOT_FOUND");
    const copy = await copyToDraft(tx, source, input.actor, { label: input.label, lang });
    return { versionId: copy.version.id, number: copy.version.number };
  });
}

/** Libellé libre d'une version (brouillon ou validée ; ne change pas son contenu). */
export async function renameVersion(
  db: Db,
  input: { versionId: string; label: string | null; actor: string; lang?: Lang },
) {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const [version] = await tx.select().from(mrrVersion).where(eq(mrrVersion.id, input.versionId));
    if (!version) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (version.status === "ARCHIVED") throw fail(lang, "archivedReadOnly", {}, "LOCKED");
    const label = input.label?.trim() || null;
    await tx.update(mrrVersion).set({ label }).where(eq(mrrVersion.id, version.id));
    await journal(tx, {
      mrrId: version.mrrId,
      versionId: version.id,
      versionNumber: version.number,
      actor: input.actor,
      kind: "version.rename",
      summary: label
        ? `Version v${version.number} renommée « ${label} »`
        : `Libellé de v${version.number} retiré`,
      detail: { before: version.label, after: label },
      msg: label
        ? { code: "version.rename", params: { number: String(version.number), label } }
        : { code: "version.unlabel", params: { number: String(version.number) } },
    });
  });
}

function remapPatch(
  patch: MrrPatch,
  maps: {
    scenarioMap: Map<string, string>;
    lineMap: Map<string, string>;
    psMap: Map<string, string | undefined>;
  },
): MrrPatch {
  const scenario = (id: string) => (isTempId(id) ? id : (maps.scenarioMap.get(id) ?? id));
  const line = (id: string) => (isTempId(id) ? id : (maps.lineMap.get(id) ?? id));
  const ps = (id: string) => maps.psMap.get(id) ?? id;
  return {
    scenarios: patch.scenarios && {
      create: patch.scenarios.create?.map((s) => ({
        ...s,
        copyFrom: s.copyFrom ? scenario(s.copyFrom) : null,
      })),
      update: patch.scenarios.update?.map((s) => ({ ...s, id: scenario(s.id) })),
      delete: patch.scenarios.delete?.map(scenario),
    },
    lines: patch.lines && {
      create: patch.lines.create?.map((l) => ({ ...l, scenarioId: scenario(l.scenarioId) })),
      update: patch.lines.update?.map((l) => ({ ...l, id: line(l.id) })),
      delete: patch.lines.delete?.map(line),
    },
    values: patch.values?.map((v) => ({ ...v, lineId: line(v.lineId) })),
    ps: patch.ps && {
      create: patch.ps.create?.map((p) => ({ ...p, scenarioId: scenario(p.scenarioId) })),
      update: patch.ps.update?.map((p) => ({ ...p, id: ps(p.id) })),
      delete: patch.ps.delete?.map(ps),
    },
  };
}

export type PatchResult = {
  versionId: string;
  versionNumber: number;
  revision: number;
  /** Vrai si un nouveau brouillon a été créé depuis une version validée. */
  forked: boolean;
  /** Identifiant temporaire → identifiant enregistré. */
  ids: Record<string, string>;
};

function assertAmount(value: string, label: string, allowNegative = false, lang?: Lang) {
  let amount: InstanceType<typeof D>;
  try {
    amount = new D(value);
  } catch {
    throw fail(lang, "amountUnreadable", { label });
  }
  if (!amount.isFinite()) throw fail(lang, "amountUnreadable", { label });
  if (!allowNegative && amount.lt(0)) throw fail(lang, "amountNegative", { label });
  return amount;
}

/** Applique une modification à une version (brouillon, ou copie d'une version validée). */
export async function applyPatch(
  db: Db,
  input: {
    versionId: string;
    revision: number;
    patch: MrrPatch;
    actor: string;
    kind: string;
    summary: string;
    /** Métadonnées structurées (mouvement, identité, avant / après) pour l'historique. */
    meta?: unknown;
    /** Message structuré du journal (`journal.<code>`), en plus du résumé français. */
    msg?: JournalMsg | null;
    lang?: Lang;
  },
): Promise<PatchResult> {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const source = await loadVersion(tx, input.versionId);
    if (!source) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (source.version.status === "ARCHIVED") throw fail(lang, "archivedReadOnly", {}, "LOCKED");
    if (source.version.revision !== input.revision) throw fail(lang, "conflictVersionTab", {}, "CONFLICT");
    let patch = input.patch;
    let versionId = source.version.id;
    let versionNumber = source.version.number;
    let revision = source.version.revision;
    let forked = false;
    let data = source;
    const ids: Record<string, string> = {};
    if (source.version.status === "VALIDATED") {
      const copy = await copyToDraft(tx, source, input.actor, { lang });
      patch = remapPatch(patch, copy);
      versionId = copy.version.id;
      versionNumber = copy.version.number;
      revision = copy.version.revision;
      forked = true;
      for (const [from, to] of copy.lineMap) ids[from] = to;
      for (const [from, to] of copy.scenarioMap) ids[from] = to;
      for (const [from, to] of copy.psMap) if (to) ids[from] = to;
      data = (await loadVersion(tx, versionId)) as VersionData;
    }
    const closing = data.closingMonth;
    const horizon = data.horizon;
    const lineById = new Map(data.lines.map((line) => [line.id, line]));
    const psById = new Map(data.ps.map((row) => [row.id, row]));
    const scenarioIds = new Set(data.scenarios.map((s) => s.id));
    const before: { lineId: string; month: string; amount: string }[] = [];
    let scenarioPosition = data.scenarios.length;
    let linePosition = data.lines.length;

    // Scénarios
    for (const scenario of patch.scenarios?.create ?? []) {
      const code = scenario.code.trim().toUpperCase();
      if (!code || !scenario.label.trim()) throw fail(lang, "scenarioCodeLabelRequired");
      if (data.scenarios.some((s) => s.code.toUpperCase() === code)) {
        throw fail(lang, "scenarioCodeExists", { code });
      }
      const [row] = await tx
        .insert(mrrScenario)
        .values({ versionId, code, label: scenario.label.trim(), position: scenarioPosition++ })
        .returning({ id: mrrScenario.id });
      ids[scenario.tempId] = row.id;
      scenarioIds.add(row.id);
      if (scenario.copyFrom) {
        const from = data.scenarios.find((s) => s.id === scenario.copyFrom);
        if (!from) throw fail(lang, "scenarioSourceMissing");
        await insertLinesInto(tx, versionId, row.id, data, from.id);
      }
    }
    for (const scenario of patch.scenarios?.update ?? []) {
      if (!scenarioIds.has(scenario.id)) throw fail(lang, "scenarioNotFound");
      const code = scenario.code?.trim().toUpperCase();
      if (code !== undefined) {
        if (!code) throw fail(lang, "scenarioCodeRequired");
        if (data.scenarios.some((s) => s.id !== scenario.id && s.code.toUpperCase() === code)) {
          throw fail(lang, "scenarioCodeExists", { code });
        }
      }
      const previous = data.scenarios.find((s) => s.id === scenario.id);
      if (code !== undefined && previous && previous.code !== code) {
        // Les confirmations d'avoir suivent le code du scénario.
        await tx
          .update(mrrNegativeAck)
          .set({ scenarioCode: code })
          .where(
            and(eq(mrrNegativeAck.versionId, versionId), eq(mrrNegativeAck.scenarioCode, previous.code)),
          );
      }
      await tx
        .update(mrrScenario)
        .set({
          ...(code !== undefined ? { code } : {}),
          ...(scenario.label !== undefined ? { label: scenario.label.trim() } : {}),
        })
        .where(and(eq(mrrScenario.id, scenario.id), eq(mrrScenario.versionId, versionId)));
    }
    for (const id of patch.scenarios?.delete ?? []) {
      if (!scenarioIds.has(id)) throw fail(lang, "scenarioNotFound");
      if (scenarioIds.size <= 1) throw fail(lang, "scenarioLast");
      await tx.delete(mrrScenario).where(and(eq(mrrScenario.id, id), eq(mrrScenario.versionId, versionId)));
      scenarioIds.delete(id);
    }
    const scenarioOf = (id: string) => (isTempId(id) ? ids[id] : id);

    // Lignes
    for (const line of patch.lines?.create ?? []) {
      const scenarioId = scenarioOf(line.scenarioId);
      if (!scenarioId || !scenarioIds.has(scenarioId)) throw fail(lang, "scenarioUnknownNewLine");
      if (!line.client.trim() || !line.projectCode.trim() || !line.product.trim()) {
        throw fail(lang, "identityRequired");
      }
      if (!isFrequency(line.frequency)) throw fail(lang, "unknownFrequency");
      const [row] = await tx
        .insert(mrrLine)
        .values({
          versionId,
          scenarioId,
          client: line.client.trim(),
          projectCode: line.projectCode.trim(),
          projectName: line.projectName?.trim() || null,
          product: line.product.trim(),
          startDate: line.startDate || null,
          frequency: line.frequency,
          vatPercent: vatString(line.vatPercent, lang),
          origin: "manual",
          position: linePosition++,
        })
        .returning({ id: mrrLine.id });
      ids[line.tempId] = row.id;
    }
    for (const update of patch.lines?.update ?? []) {
      const line = lineById.get(update.id);
      if (!line) throw fail(lang, "lineNotFound");
      const identityChanged = ["client", "projectCode", "product"].some(
        (field) =>
          update[field as "client"] !== undefined && update[field as "client"] !== line[field as "client"],
      );
      if (identityChanged && Object.keys(line.values).some((month) => isActualMonth(month, closing))) {
        throw fail(lang, "lineIdentityLocked", {}, "LOCKED");
      }
      if (update.frequency !== undefined && !isFrequency(update.frequency)) {
        throw fail(lang, "unknownFrequency");
      }
      if (identityChanged) {
        const owner = data.scenarios.find((s) => s.id === line.scenarioId);
        if (owner) {
          // Les confirmations d'avoir suivent l'identité de la ligne.
          await tx
            .update(mrrNegativeAck)
            .set({
              client: update.client?.trim() ?? line.client,
              projectCode: update.projectCode?.trim() ?? line.projectCode,
              product: update.product?.trim() ?? line.product,
            })
            .where(
              and(
                eq(mrrNegativeAck.versionId, versionId),
                eq(mrrNegativeAck.scenarioCode, owner.code),
                eq(mrrNegativeAck.client, line.client),
                eq(mrrNegativeAck.projectCode, line.projectCode),
                eq(mrrNegativeAck.product, line.product),
              ),
            );
        }
      }
      await tx
        .update(mrrLine)
        .set({
          ...(update.client !== undefined ? { client: update.client.trim() } : {}),
          ...(update.projectCode !== undefined ? { projectCode: update.projectCode.trim() } : {}),
          ...(update.product !== undefined ? { product: update.product.trim() } : {}),
          ...(update.projectName !== undefined ? { projectName: update.projectName?.trim() || null } : {}),
          ...(update.startDate !== undefined ? { startDate: update.startDate || null } : {}),
          ...(update.frequency !== undefined ? { frequency: update.frequency } : {}),
          ...(update.vatPercent !== undefined ? { vatPercent: vatString(update.vatPercent, lang) } : {}),
        })
        .where(and(eq(mrrLine.id, update.id), eq(mrrLine.versionId, versionId)));
    }
    for (const id of patch.lines?.delete ?? []) {
      const line = lineById.get(id);
      if (!line) throw fail(lang, "lineNotFound");
      if (Object.keys(line.values).some((month) => isActualMonth(month, closing))) {
        throw fail(lang, "lineDeleteLocked", {}, "LOCKED");
      }
      await tx.delete(mrrLine).where(and(eq(mrrLine.id, id), eq(mrrLine.versionId, versionId)));
    }

    // Valeurs mensuelles
    for (const value of patch.values ?? []) {
      const lineId = isTempId(value.lineId) ? ids[value.lineId] : value.lineId;
      if (!lineId || (!lineById.has(lineId) && !Object.values(ids).includes(lineId))) {
        throw fail(lang, "lineNotFoundForValue");
      }
      if (!/^\d{4}-\d{2}$/.test(value.month) || value.month < horizon.start || value.month > horizon.end) {
        throw fail(lang, "monthOutOfHorizon", { month: value.month });
      }
      if (isActualMonth(value.month, closing)) {
        throw fail(lang, "monthActualLocked", { month: value.month }, "LOCKED");
      }
      // Un MRR négatif (avoir) est accepté : il apparaît en avertissement dans les contrôles.
      const amount = assertAmount(value.amount, `MRR ${value.month}`, true, lang);
      before.push({ lineId, month: value.month, amount: lineById.get(lineId)?.values[value.month] ?? "0" });
      await tx.delete(mrrValue).where(and(eq(mrrValue.lineId, lineId), eq(mrrValue.month, value.month)));
      if (!amount.eq(0)) {
        await tx
          .insert(mrrValue)
          .values({ lineId, versionId, month: value.month, amount: amount.toFixed(2) });
      }
    }

    // Professional Services
    const checkPsMonth = (month: string) => {
      if (!/^\d{4}-\d{2}$/.test(month) || month < horizon.start || month > horizon.end) {
        throw fail(lang, "psMonthOutOfHorizon", { month });
      }
      if (isActualMonth(month, closing)) {
        throw fail(lang, "psMonthActualLocked", { month }, "LOCKED");
      }
    };
    for (const row of patch.ps?.create ?? []) {
      const scenarioId = scenarioOf(row.scenarioId);
      if (!scenarioId || !scenarioIds.has(scenarioId)) throw fail(lang, "psUnknownScenario");
      if (!row.client.trim()) throw fail(lang, "psClientRequired");
      checkPsMonth(row.month);
      const amount = assertAmount(row.amount, mrrT(lang ?? "fr")("repo.err.psAmountLabel"), true, lang);
      const [created] = await tx
        .insert(mrrPsRow)
        .values({
          versionId,
          scenarioId,
          client: row.client.trim(),
          projectCode: row.projectCode?.trim() || null,
          projectName: row.projectName?.trim() || null,
          product: row.product?.trim() || null,
          month: row.month,
          amount: amount.toFixed(2),
          vatPercent: vatString(row.vatPercent, lang),
          source: "manual",
        })
        .returning({ id: mrrPsRow.id });
      ids[row.tempId] = created.id;
    }
    for (const update of patch.ps?.update ?? []) {
      const row = psById.get(update.id);
      if (!row) throw fail(lang, "psNotFound");
      checkPsMonth(row.month);
      if (update.month !== undefined) checkPsMonth(update.month);
      await tx
        .update(mrrPsRow)
        .set({
          ...(update.client !== undefined ? { client: update.client.trim() } : {}),
          ...(update.projectCode !== undefined ? { projectCode: update.projectCode?.trim() || null } : {}),
          ...(update.product !== undefined ? { product: update.product?.trim() || null } : {}),
          ...(update.projectName !== undefined ? { projectName: update.projectName?.trim() || null } : {}),
          ...(update.month !== undefined ? { month: update.month } : {}),
          ...(update.amount !== undefined
            ? {
                amount: assertAmount(
                  update.amount,
                  mrrT(lang ?? "fr")("repo.err.psAmountLabel"),
                  true,
                  lang,
                ).toFixed(2),
              }
            : {}),
          ...(update.vatPercent !== undefined ? { vatPercent: vatString(update.vatPercent, lang) } : {}),
        })
        .where(and(eq(mrrPsRow.id, update.id), eq(mrrPsRow.versionId, versionId)));
    }
    for (const id of patch.ps?.delete ?? []) {
      const row = psById.get(id);
      if (!row) throw fail(lang, "psNotFound");
      checkPsMonth(row.month);
      await tx.delete(mrrPsRow).where(and(eq(mrrPsRow.id, id), eq(mrrPsRow.versionId, versionId)));
    }

    const [updated] = await tx
      .update(mrrVersion)
      .set({ revision: revision + 1, updatedAt: new Date(), updatedBy: input.actor })
      .where(
        and(eq(mrrVersion.id, versionId), eq(mrrVersion.revision, revision), eq(mrrVersion.status, "DRAFT")),
      )
      .returning();
    if (!updated) throw fail(lang, "conflictVersion", {}, "CONFLICT");
    await journal(tx, {
      mrrId: data.version.mrrId,
      versionId,
      versionNumber,
      actor: input.actor,
      kind: input.kind,
      summary: input.summary,
      detail: { patch: input.patch, before, meta: input.meta ?? null },
      msg: input.msg,
    });
    return { versionId, versionNumber, revision: updated.revision, forked, ids };
  });
}

/** Copie les lignes, valeurs et PS d'un scénario vers un autre scénario de la même version. */
async function insertLinesInto(
  tx: Executor,
  versionId: string,
  scenarioId: string,
  data: VersionData,
  from: string,
) {
  const content = versionToContent({
    ...data,
    scenarios: data.scenarios.filter((s) => s.id === from),
    lines: data.lines.filter((l) => l.scenarioId === from),
    ps: data.ps.filter((p) => p.scenarioId === from),
  });
  const lines = content.lines;
  const created: string[] = [];
  await chunks(lines, LINE_BATCH, async (chunk) => {
    const rows = await tx
      .insert(mrrLine)
      .values(
        chunk.map((line, index) => ({
          versionId,
          scenarioId,
          client: line.client,
          projectCode: line.projectCode,
          projectName: line.projectName ?? null,
          product: line.product,
          startDate: line.startDate ?? null,
          frequency: line.frequency,
          vatPercent: line.vatPercent,
          origin: line.origin,
          position: created.length + index,
        })),
      )
      .returning({ id: mrrLine.id });
    created.push(...rows.map((row) => row.id));
  });
  const values = lines.flatMap((line, index) =>
    Object.entries(line.values).map(([month, amount]) => ({
      lineId: created[index],
      versionId,
      month,
      amount,
    })),
  );
  await chunks(values, VALUE_BATCH, (chunk) => tx.insert(mrrValue).values(chunk));
  const ps = content.ps.map(({ scenarioKey: _key, ...row }) => ({ ...row, versionId, scenarioId }));
  await chunks(ps, LINE_BATCH, (chunk) => tx.insert(mrrPsRow).values(chunk));
}

/** Valide (fige) un brouillon après contrôle bloquant. */
export async function validateVersion(
  db: Db,
  input: { versionId: string; revision: number; actor: string; note?: string | null; lang?: Lang },
): Promise<VersionMeta> {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const data = await loadVersion(tx, input.versionId);
    if (!data) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (data.version.status !== "DRAFT") throw fail(lang, "onlyDraftValidate", {}, "LOCKED");
    if (data.version.revision !== input.revision) throw fail(lang, "conflictDraft", {}, "CONFLICT");
    if (data.lines.length === 0 && data.ps.length === 0) throw fail(lang, "emptyMrr");
    // Les MRR négatifs non confirmés restent un avertissement : la validation n'est jamais bloquée.
    const report = checkVersion(data, lang, await loadNegativeAcks(tx, data.version.id));
    if (!report.valid) {
      throw fail(
        lang,
        "validationBlocked",
        { controls: report.blocking.map((c) => `${c.label} (${c.count})`).join(", ") },
        "VALIDATION",
        report.blocking,
      );
    }
    const [updated] = await tx
      .update(mrrVersion)
      .set({
        status: "VALIDATED",
        revision: data.version.revision + 1,
        validatedAt: new Date(),
        validatedBy: input.actor,
        note: input.note?.trim() || data.version.note,
        updatedAt: new Date(),
        updatedBy: input.actor,
      })
      .where(and(eq(mrrVersion.id, input.versionId), eq(mrrVersion.revision, input.revision)))
      .returning();
    if (!updated) throw fail(lang, "conflictDraft", {}, "CONFLICT");
    const validateNote = input.note?.trim();
    await journal(tx, {
      mrrId: data.version.mrrId,
      versionId: updated.id,
      versionNumber: updated.number,
      actor: input.actor,
      kind: "version.validate",
      summary: `Version v${updated.number} validée${validateNote ? ` — ${validateNote}` : ""}`,
      msg: validateNote
        ? { code: "version.validateNote", params: { number: String(updated.number), note: validateNote } }
        : { code: "version.validate", params: { number: String(updated.number) } },
    });
    await tx.insert(auditLog).values({
      actor: input.actor,
      module: "mrr",
      action: "validate",
      entity: "mrr_version",
      entityId: updated.id,
      after: { number: updated.number, closingMonth: data.closingMonth },
    });
    return toMeta(updated);
  });
}

/** Supprime un brouillon (le MRR disparaît s'il n'a plus de version). */
export async function discardDraft(db: Db, input: { versionId: string; actor: string; lang?: Lang }) {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const [version] = await tx.select().from(mrrVersion).where(eq(mrrVersion.id, input.versionId));
    if (!version) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (version.status !== "DRAFT") throw fail(lang, "onlyDraftDelete", {}, "LOCKED");
    await tx.delete(mrrVersion).where(eq(mrrVersion.id, version.id));
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(mrrVersion)
      .where(eq(mrrVersion.mrrId, version.mrrId));
    if (count === 0) {
      await tx.delete(mrr).where(eq(mrr.id, version.mrrId));
    } else {
      await journal(tx, {
        mrrId: version.mrrId,
        versionId: null,
        versionNumber: version.number,
        actor: input.actor,
        kind: "version.discard",
        summary: `Brouillon v${version.number} supprimé`,
        msg: { code: "version.discard", params: { number: String(version.number) } },
      });
    }
    await tx.insert(auditLog).values({
      actor: input.actor,
      module: "mrr",
      action: "discard",
      entity: "mrr_version",
      entityId: version.id,
      before: { number: version.number, mrrId: version.mrrId },
    });
    return { mrrDeleted: count === 0, mrrId: version.mrrId };
  });
}

/** Retire une version validée des listes (elle reste consultable). */
export async function archiveVersion(db: Db, input: { versionId: string; actor: string; lang?: Lang }) {
  const lang = input.lang;
  return db.transaction(async (tx) => {
    const [version] = await tx.select().from(mrrVersion).where(eq(mrrVersion.id, input.versionId));
    if (!version) throw fail(lang, "notFound", {}, "NOT_FOUND");
    if (version.status !== "VALIDATED") throw fail(lang, "onlyValidatedArchive");
    await tx
      .update(mrrVersion)
      .set({
        status: "ARCHIVED",
        revision: version.revision + 1,
        updatedAt: new Date(),
        updatedBy: input.actor,
      })
      .where(eq(mrrVersion.id, version.id));
    await journal(tx, {
      mrrId: version.mrrId,
      versionId: version.id,
      versionNumber: version.number,
      actor: input.actor,
      kind: "version.archive",
      summary: `Version v${version.number} archivée`,
      msg: { code: "version.archive", params: { number: String(version.number) } },
    });
  });
}

/** Versions validées (non archivées), de la plus récente à la plus ancienne. */
export async function validatedVersions(db: Executor) {
  const rows = await db
    .select({
      version: mrrVersion,
      closingMonth: sql<string>`coalesce(${mrrVersion.closingMonth}, ${mrr.closingMonth})`,
    })
    .from(mrrVersion)
    .innerJoin(mrr, eq(mrr.id, mrrVersion.mrrId))
    .where(eq(mrrVersion.status, "VALIDATED"))
    .orderBy(desc(mrrVersion.validatedAt));
  return rows;
}

/** Dernière version validée d'un MRR antérieur au mois donné (report de prévision). */
export async function latestValidatedBefore(db: Executor, closingMonth: IsoMonth) {
  const [row] = await db
    .select({
      version: mrrVersion,
      closingMonth: sql<string>`coalesce(${mrrVersion.closingMonth}, ${mrr.closingMonth})`,
    })
    .from(mrrVersion)
    .innerJoin(mrr, eq(mrr.id, mrrVersion.mrrId))
    .where(
      and(
        inArray(mrrVersion.status, ["VALIDATED", "DRAFT"]),
        lt(sql`coalesce(${mrrVersion.closingMonth}, ${mrr.closingMonth})`, closingMonth),
      ),
    )
    .orderBy(desc(sql`coalesce(${mrrVersion.closingMonth}, ${mrr.closingMonth})`), desc(mrrVersion.number))
    .limit(1);
  return row ?? null;
}

/**
 * Mois « fin d'exercice » affiché à côté du MRR de clôture : décembre de l'année de clôture, ou
 * décembre suivant quand la clôture est déjà en décembre (sinon les deux colonnes seraient identiques),
 * borné à la fin de l'horizon.
 */
export function versionYearEnd(closingMonth: IsoMonth, horizonEnd: IsoMonth): IsoMonth {
  const year = Number(closingMonth.slice(0, 4)) + (closingMonth.endsWith("-12") ? 1 : 0);
  const target = `${year}-12`;
  return target > horizonEnd && horizonEnd > closingMonth ? horizonEnd : target;
}

/** Toutes les versions (brouillons, validées, archivées) avec clôture effective et indicateurs clés. */
export async function listVersions(db: Executor): Promise<VersionListItem[]> {
  const owners = new Map((await db.select().from(mrr)).map((row) => [row.id, row]));
  const versions = await db.select().from(mrrVersion);
  // Scénario de référence d'une version = le premier dans l'ordre d'affichage (plus petite position),
  // et non « position 0 » : après suppression ou réordonnancement, la position 0 peut ne plus exister.
  const scenarioRows = await db
    .select({ id: mrrScenario.id, versionId: mrrScenario.versionId, position: mrrScenario.position })
    .from(mrrScenario);
  const scenarioCounts = new Map<string, number>();
  const mainScenario = new Map<string, { id: string; position: number }>();
  for (const row of scenarioRows) {
    scenarioCounts.set(row.versionId, (scenarioCounts.get(row.versionId) ?? 0) + 1);
    const current = mainScenario.get(row.versionId);
    if (!current || row.position < current.position) mainScenario.set(row.versionId, row);
  }
  const mainIds = new Set([...mainScenario.values()].map((s) => s.id));
  const lineCounts = new Map<string, number>();
  for (const row of await db
    .select({
      scenarioId: mrrLine.scenarioId,
      versionId: mrrLine.versionId,
      count: sql<number>`count(*)::int`,
    })
    .from(mrrLine)
    .groupBy(mrrLine.scenarioId, mrrLine.versionId)) {
    if (mainIds.has(row.scenarioId)) lineCounts.set(row.versionId, row.count);
  }
  const sums = await db
    .select({
      scenarioId: mrrLine.scenarioId,
      versionId: mrrValue.versionId,
      month: mrrValue.month,
      total: sql<string>`sum(${mrrValue.amount})::text`,
    })
    .from(mrrValue)
    .innerJoin(mrrLine, eq(mrrLine.id, mrrValue.lineId))
    .groupBy(mrrLine.scenarioId, mrrValue.versionId, mrrValue.month);
  const totals = new Map<string, Map<string, string>>();
  for (const row of sums) {
    if (!mainIds.has(row.scenarioId)) continue;
    const map = totals.get(row.versionId) ?? new Map<string, string>();
    map.set(row.month, row.total);
    totals.set(row.versionId, map);
  }
  const items = versions.map((row): VersionListItem => {
    const closingMonth = row.closingMonth ?? owners.get(row.mrrId)?.closingMonth ?? row.horizonStart;
    const byMonth = totals.get(row.id);
    const yearEndMonth = versionYearEnd(closingMonth, row.horizonEnd);
    return {
      ...toMeta(row),
      closingMonth,
      horizon: { start: row.horizonStart, end: row.horizonEnd },
      scenarioCount: scenarioCounts.get(row.id) ?? 0,
      lineCount: lineCounts.get(row.id) ?? 0,
      closingMrr: amountString(byMonth?.get(closingMonth) ?? "0"),
      yearEndMrr: amountString(byMonth?.get(yearEndMonth) ?? "0"),
      yearEndMonth,
    };
  });
  return items.sort((a, b) =>
    a.closingMonth === b.closingMonth ? b.number - a.number : a.closingMonth < b.closingMonth ? 1 : -1,
  );
}

export type MovementHistoryEntry = {
  id: string;
  at: string;
  actor: string;
  versionNumber: number | null;
  kind: string;
  summary: string;
  meta: EditMeta | null;
};

export type MovementHistoryFilter = {
  scenarioCode?: string;
  client?: string;
  projectCode?: string;
  product?: string;
  month?: IsoMonth;
  type?: MovementType;
};

const same = (a: string | undefined, b: string | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Historique d'un mouvement : modifications du journal de la famille de versions, filtrées
 * par identité (client / code projet / produit), mois d'effet et type de mouvement.
 */
export async function movementHistory(
  db: Executor,
  mrrId: string,
  filter: MovementHistoryFilter,
  limit = 100,
): Promise<MovementHistoryEntry[]> {
  const rows = await db
    .select()
    .from(mrrChange)
    .where(and(eq(mrrChange.mrrId, mrrId), inArray(mrrChange.kind, ["mrr.edit", "mrr.undo"])))
    .orderBy(desc(mrrChange.at))
    .limit(1000);
  const entries: MovementHistoryEntry[] = [];
  for (const row of rows) {
    const meta = ((row.detail as { meta?: EditMeta | null } | null)?.meta ?? null) as EditMeta | null;
    if (!meta) continue;
    if (filter.scenarioCode && !same(meta.scenarioCode, filter.scenarioCode)) continue;
    if (filter.client !== undefined && !same(meta.identity.client, filter.client)) continue;
    if (filter.projectCode !== undefined && !same(meta.identity.projectCode, filter.projectCode)) continue;
    if (filter.product !== undefined && !same(meta.identity.product, filter.product)) continue;
    // Un décalage figure dans l'historique de ses deux mois (origine et arrivée).
    if (filter.month && meta.month !== filter.month && meta.toMonth !== filter.month) continue;
    if (filter.type && meta.type !== filter.type && meta.toType !== filter.type) continue;
    entries.push({
      id: row.id,
      at: row.at.toISOString(),
      actor: row.actor,
      versionNumber: row.versionNumber,
      kind: row.kind,
      summary: row.summary,
      meta,
    });
    if (entries.length >= limit) break;
  }
  return entries;
}
