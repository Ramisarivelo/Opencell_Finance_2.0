import type { EngineRun } from "./run-engine";
import type { SaveStatus } from "./use-cutoff-draft";

/** État d'enregistrement unique pour plusieurs brouillons : le plus préoccupant l'emporte. */
export function combineStatus(...statuses: SaveStatus[]): SaveStatus {
  for (const status of ["error", "saving", "pending", "saved"] as const) {
    if (statuses.includes(status)) return status;
  }
  return "idle";
}

/** Clôture enregistrée la plus récente, strictement avant `month` ; null s'il n'y en a pas. */
export function previousClosing(months: readonly string[], month: string): string | null {
  return (
    [...months]
      .filter((m) => m < month)
      .sort()
      .at(-1) ?? null
  );
}

/** Total d'un moteur par clé (`ht`, `vat` ou `tva`, `ttc`) ; « 0 » s'il n'y a rien. */
export function totalOf(run: EngineRun, key: "ht" | "vat" | "ttc"): string {
  const items = run.totals.items;
  const item =
    items.find((i) => i.key === key) ?? (key === "vat" ? items.find((i) => i.key === "tva") : undefined);
  return item?.value || "0";
}
