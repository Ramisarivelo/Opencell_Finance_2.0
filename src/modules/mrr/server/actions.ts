"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";
import { loadFactRevenue } from "@/lib/integrations/powerbi/fact-revenue";
import { requireUser } from "@/lib/server/session";
import { alignActuals, contentFromActuals, defaultHorizon, deriveActuals } from "../engine/actuals";
import { type EditRequest, planEdit } from "../engine/edit";
import { DEFAULT_SCENARIOS, type MrrContent, type MrrPatch } from "../engine/model";
import {
  applyPatch,
  createMrr,
  listChanges,
  listMrrs,
  loadVersion,
  replaceDraftContent,
  validateVersion,
  versionToContent,
} from "./repository";

const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const amount = z.string().regex(/^-?\d{1,14}(\.\d{1,2})?$/);
const text = z.string().trim().min(1).max(300);
const vat = z.enum(["0", "20"]).nullable();
const frequency = z.enum(["Monthly", "Quarterly", "Semi-annual", "Annual"]);
const attributes = z.object({ client: text, projectCode: text, product: text, frequency, vatPercent: vat });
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
    action: z.enum(["add", "modify", "cancel"]),
    type: z.enum(["New", "Upsell", "Downsell", "Churn"]),
    amount: amount.nullable().optional(),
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
        product: text,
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

export async function mrrState(versionId?: string) {
  await requireUser();
  const db = await getDb();
  const summaries = await listMrrs(db);
  const id = versionId ? z.uuid().parse(versionId) : summaries[0]?.versions[0]?.id;
  const data = id ? await loadVersion(db, id) : null;
  return { summaries, data, changes: data ? await listChanges(db, data.version.mrrId) : [] };
}

export async function initializeMrr(closing: string, imported?: MrrContent) {
  const user = await requireUser();
  const closingMonth = month.parse(closing);
  const db = await getDb();
  const facts = await loadFactRevenue(db);
  if (!facts.snapshot)
    throw new Error("Actualisez Fact_Revenue depuis Sources de données avant d'initialiser les mois réels.");
  const horizon = imported ? contentSchema.parse(imported).horizon : defaultHorizon(closingMonth);
  if (
    horizon.start > closingMonth ||
    horizon.end < closingMonth ||
    Number(horizon.end.slice(0, 4)) - Number(horizon.start.slice(0, 4)) > 10
  )
    throw new Error("L'horizon doit inclure la clôture et ne pas dépasser dix ans.");
  const actuals = deriveActuals(facts.lines, { closingMonth, fromMonth: horizon.start });
  const content = imported
    ? alignActuals(contentSchema.parse(imported), actuals).content
    : contentFromActuals(actuals, DEFAULT_SCENARIOS, horizon);
  const created = await createMrr(db, {
    closingMonth,
    content,
    origin: imported ? "import" : "fact_revenue",
    actualsSource: "fact_revenue",
    actor: user.email,
    summary: imported ? "Import MRR et alignement des mois réels" : "Initialisation depuis Fact_Revenue",
    detail: actuals.report,
  });
  return mrrState(created.versionId);
}

export async function editMrr(versionId: string, revision: number, scenarioId: string, request: EditRequest) {
  const user = await requireUser();
  z.uuid().parse(versionId);
  z.uuid().parse(scenarioId);
  z.number().int().positive().parse(revision);
  const db = await getDb();
  const data = await loadVersion(db, versionId);
  if (!data || !data.scenarios.some((s) => s.id === scenarioId)) throw new Error("Scénario introuvable.");
  const parsedRequest = editSchema.parse(request);
  const plan = planEdit(
    {
      scenarioId,
      lines: data.lines.filter((l) => l.scenarioId === scenarioId),
      horizon: data.horizon,
      closingMonth: data.closingMonth,
    },
    parsedRequest,
  );
  const result = await applyPatch(db, {
    versionId,
    revision,
    patch: plan.patch,
    actor: user.email,
    kind: "mrr.edit",
    summary: plan.summary,
  });
  return mrrState(result.versionId);
}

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
    product?: string;
    month?: string;
    amount?: string;
    vatPercent?: "0" | "20" | null;
    scenarioId?: string;
  },
) {
  const user = await requireUser();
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
      throw new Error("Action inconnue.");
  }
  const result = await applyPatch(await getDb(), {
    versionId,
    revision,
    patch,
    actor: user.email,
    kind: input.action,
    summary: `${input.action} : ${input.label ?? input.client ?? input.id ?? ""}`,
  });
  return mrrState(result.versionId);
}

export async function validateMrr(versionId: string, revision: number) {
  const user = await requireUser();
  await validateVersion(await getDb(), {
    versionId: z.uuid().parse(versionId),
    revision: z.number().int().positive().parse(revision),
    actor: user.email,
  });
  return mrrState(versionId);
}

export async function refreshMrrActuals(versionId: string, revision: number) {
  const user = await requireUser();
  const db = await getDb();
  const data = await loadVersion(db, z.uuid().parse(versionId));
  if (!data || data.version.status !== "DRAFT" || data.version.revision !== revision)
    throw new Error("Rechargez le brouillon avant l'actualisation.");
  const facts = await loadFactRevenue(db);
  if (!facts.snapshot) throw new Error("Aucun instantané Fact_Revenue.");
  const actuals = deriveActuals(facts.lines, {
    closingMonth: data.closingMonth,
    fromMonth: data.horizon.start,
  });
  const aligned = alignActuals(versionToContent(data), actuals);
  const result = await replaceDraftContent(db, {
    mrrId: data.version.mrrId,
    expectedRevision: revision,
    content: aligned.content,
    origin: data.version.origin,
    actualsSource: "fact_revenue",
    actor: user.email,
    kind: "actuals.refresh",
    summary: "Actualisation des mois réels",
    detail: aligned.report,
  });
  return mrrState(result.versionId);
}
