import { type EditRequest, identityKey, type NewLineDraft } from "./edit";
import type { MrrLine, MrrPatch } from "./model";

/**
 * Portée d'une modification : le scénario courant, tous les scénarios, ou une sélection.
 * Les lignes n'ont pas le même identifiant d'un scénario à l'autre : une demande formulée sur une ligne du
 * scénario de départ est donc traduite, scénario par scénario, vers la ligne de même identité
 * (client × code projet × produit).
 */

function draftOf(line: MrrLine): NewLineDraft {
  return {
    client: line.client,
    projectCode: line.projectCode,
    projectName: line.projectName ?? null,
    product: line.product,
    startDate: line.startDate ?? null,
    frequency: line.frequency,
    vatPercent: line.vatPercent,
  };
}

/**
 * Traduit une demande d'édition du scénario de départ vers un autre scénario. `null` quand la demande ne
 * s'applique pas là (ligne absente et demande qui ne peut pas la créer : modifier, annuler, décaler,
 * changer les attributs ou supprimer une ligne qui n'existe pas dans ce scénario).
 */
export function retargetRequest(
  request: EditRequest,
  sourceLines: MrrLine[],
  targetLines: MrrLine[],
): EditRequest | null {
  const find = (identity: { client: string; projectCode: string; product: string }) =>
    targetLines.find((line) => identityKey(line) === identityKey(identity));

  if (request.kind === "attributes" || request.kind === "delete-line") {
    const source = sourceLines.find((line) => line.id === request.lineId);
    const mine = source ? find(source) : undefined;
    return mine ? { ...request, lineId: mine.id } : null;
  }

  let draft: NewLineDraft | null = null;
  if (request.lineId) {
    const source = sourceLines.find((line) => line.id === request.lineId);
    if (!source) return null;
    draft = draftOf(source);
  } else if (request.newLine) {
    draft = request.newLine;
  }
  if (!draft) return null;
  const mine = find(draft);
  if (mine) return { ...request, lineId: mine.id, newLine: undefined };
  // Seuls l'ajout d'un mouvement et le niveau de MRR savent créer la ligne manquante.
  const creates = request.kind === "level" || request.action === "add";
  return creates ? { ...request, lineId: null, newLine: draft } : null;
}

/** Fusionne des patchs de scénarios distincts (leurs lignes sont disjointes) en un seul. */
export function mergePatches(patches: MrrPatch[]): MrrPatch {
  const merged: MrrPatch = {};
  for (const patch of patches) {
    if (patch.lines) {
      merged.lines ??= {};
      for (const key of ["create", "update", "delete"] as const) {
        const items = patch.lines[key];
        if (items?.length) (merged.lines[key] as unknown[]) = [...(merged.lines[key] ?? []), ...items];
      }
    }
    if (patch.values?.length) merged.values = [...(merged.values ?? []), ...patch.values];
    if (patch.ps) {
      merged.ps ??= {};
      for (const key of ["create", "update", "delete"] as const) {
        const items = patch.ps[key];
        if (items?.length) (merged.ps[key] as unknown[]) = [...(merged.ps[key] ?? []), ...items];
      }
    }
  }
  return merged;
}
