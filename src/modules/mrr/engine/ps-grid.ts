import type { IsoMonth } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { type Lang, mrrT } from "../i18n";
import { newTempId } from "./edit";
import { isActualMonth, type MrrPatch, type NewPs, type PsRow, type PsUpdate } from "./model";
import { MovementOperationError } from "./operations";

/**
 * Saisie des Professional Services en grille : une ligne = client × projet × sous-catégorie de revenu
 * (« produit »), une colonne = un mois de prévision. Une demande décrit l'identité de la ligne et les
 * montants des mois saisis ; elle est appliquée scénario par scénario. Les mois réels (≤ clôture) ne
 * sont jamais modifiés.
 */

export type PsIdentityKey = { client: string; projectCode: string; product: string };

export type PsIdentity = PsIdentityKey & {
  projectName: string | null;
  vatPercent: "0" | "20" | null;
};

export type PsGridRequest = {
  mode: "save" | "delete";
  /** Identité de la ligne avant modification ; `null` pour une création ou une duplication. */
  original: PsIdentityKey | null;
  identity: PsIdentity;
  /** Montants par mois ; vide ou zéro supprime la cellule. */
  cells: { month: IsoMonth; amount: string }[];
};

export type PsGridPlan = {
  ps: NonNullable<MrrPatch["ps"]>;
  /** Nombre de cellules créées, modifiées ou supprimées. */
  changes: number;
};

/** Clé d'identité normalisée (casse, accents et espaces ignorés) d'une ligne Professional Services. */
export function psIdentityKey(identity: {
  client: string;
  projectCode?: string | null;
  product?: string | null;
}): string {
  return [identity.client, identity.projectCode ?? "", identity.product ?? ""]
    .map((value) => norm(value))
    .join("\u0000");
}

export function planPsGrid(
  ctx: { scenarioId: string; rows: PsRow[]; closingMonth: IsoMonth; lang?: Lang },
  request: PsGridRequest,
): PsGridPlan {
  const t = mrrT(ctx.lang ?? "fr");
  const matchKey = psIdentityKey(request.original ?? request.identity);
  const targetKey = psIdentityKey(request.identity);
  const scenarioRows = ctx.rows.filter((row) => row.scenarioId === ctx.scenarioId);
  const mine = scenarioRows.filter((row) => psIdentityKey(row) === matchKey);
  const plan: PsGridPlan = { ps: {}, changes: 0 };

  if (request.mode === "delete") {
    const ids = mine.filter((row) => !isActualMonth(row.month, ctx.closingMonth)).map((row) => row.id);
    if (ids.length) plan.ps.delete = ids;
    plan.changes = ids.length;
    return plan;
  }

  if (matchKey !== targetKey && scenarioRows.some((row) => psIdentityKey(row) === targetKey)) {
    throw new MovementOperationError(t("edit.errors.psIdentityTaken"));
  }
  const { identity } = request;
  const fields = {
    client: identity.client,
    projectCode: identity.projectCode,
    projectName: identity.projectName,
    product: identity.product,
    vatPercent: identity.vatPercent,
  };
  const differs = (row: PsRow) =>
    row.client !== fields.client ||
    (row.projectCode ?? "") !== fields.projectCode ||
    (row.projectName ?? null) !== fields.projectName ||
    (row.product ?? "") !== fields.product ||
    (row.vatPercent ?? null) !== fields.vatPercent;

  const byMonth = new Map<IsoMonth, PsRow[]>();
  for (const row of mine) byMonth.set(row.month, [...(byMonth.get(row.month) ?? []), row]);
  const covered = new Set<IsoMonth>();
  const removed = new Set<string>();
  const created: NewPs[] = [];
  const updates = new Map<string, PsUpdate>();

  for (const cell of request.cells) {
    if (isActualMonth(cell.month, ctx.closingMonth)) {
      throw new MovementOperationError(t("edit.errors.psActualMonth", { month: cell.month }));
    }
    if (covered.has(cell.month)) continue;
    covered.add(cell.month);
    const rows = byMonth.get(cell.month) ?? [];
    const blank = cell.amount.trim() === "" || new D(cell.amount).eq(0);
    if (blank) {
      for (const row of rows) removed.add(row.id);
      continue;
    }
    const amount = new D(cell.amount).toFixed(2);
    const [first, ...extra] = rows;
    if (first) {
      if (new D(first.amount).toFixed(2) !== amount || differs(first)) {
        updates.set(first.id, { id: first.id, ...fields, amount });
      }
      for (const row of extra) removed.add(row.id);
    } else {
      created.push({ tempId: newTempId(), scenarioId: ctx.scenarioId, ...fields, month: cell.month, amount });
    }
  }
  // Les autres mois de la ligne suivent un changement d'identité (client, projet, sous-catégorie, TVA).
  for (const row of mine) {
    if (covered.has(row.month) || isActualMonth(row.month, ctx.closingMonth)) continue;
    if (differs(row)) updates.set(row.id, { id: row.id, ...fields });
  }
  if (created.length) plan.ps.create = created;
  if (updates.size) plan.ps.update = [...updates.values()];
  if (removed.size) plan.ps.delete = [...removed];
  plan.changes = created.length + updates.size + removed.size;
  return plan;
}
