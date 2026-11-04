import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef } from "react";
import { toast } from "sonner";
import type { Format } from "@/lib/core/format";
import type { ActionResult, BillableStatus, EndCustomerStatus } from "../core/types";
import { vatPercent } from "../core/vat";

/** Champ natif (select) des formulaires, aligné sur les autres modules. */
export const FIELD =
  "h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60";

/** Champ natif dense des cellules de tableau (même fond que `Input`). */
export const CELL_FIELD =
  "h-8 w-full min-w-0 rounded-md border border-input bg-secondary px-2 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-input/30";

/** Liseré d'une cellule dont la donnée manque. */
export const GAP_BORDER = "border-warning/60";

/**
 * Même signal dans un tableau : les champs y sont transparents (bordure comprise, voir globals.css),
 * le liseré est donc porté par une enveloppe autour du champ.
 */
export const GAP_RING = "rounded-md bg-warning-tint/60 ring-1 ring-inset ring-warning/50";

export const END_STATUS_VARIANT: Record<EndCustomerStatus, "success" | "info" | "secondary"> = {
  active: "success",
  prospect: "info",
  inactive: "secondary",
};

export const BILLABLE_STATUS_VARIANT: Record<BillableStatus, "success" | "secondary"> = {
  active: "success",
  inactive: "secondary",
};

/** Limite des Server Actions (`bodySizeLimit` 4 Mo) : au-delà, un classeur doit être découpé. */
export const MAX_PAYLOAD_BYTES = 3_800_000;

/** Taille JSON d'une charge utile (octets), pour prévenir avant d'envoyer un classeur trop gros. */
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/** Dernière valeur rendue, lisible depuis un minuteur ou une réponse asynchrone sans les recréer. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Exécute une Server Action : une erreur métier (`ok: false`) ou une exception (réseau, session expirée)
 * devient un toast, et le résultat est toujours rendu pour que l'appelant sache s'il a réussi.
 */
export function useActionRunner() {
  const t = useTranslations("clients");
  return useCallback(
    async <T>(action: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> => {
      try {
        const result = await action();
        if (!result.ok) toast.error(result.error);
        return result;
      } catch (error) {
        const message = t("errors.UNEXPECTED", {
          message: error instanceof Error ? error.message : String(error),
        });
        toast.error(message);
        return { ok: false, error: message };
      }
    },
    [t],
  );
}

/** « 20 % », « 5,5 % » ou « — » : taux (ratio décimal) dans la langue de l'interface. */
export function vatLabel(ratio: string | null | undefined, f: Format): string {
  const percent = vatPercent(ratio);
  if (percent === null) return "—";
  const decimals = percent.includes(".") ? (percent.split(".")[1]?.length ?? 0) : 0;
  return f.percent(ratio, decimals);
}

/** Valeur de saisie d'un taux : « 0.2 » → « 20 » (virgule décimale en français). */
export function vatInput(ratio: string | null | undefined, lang: Format["lang"]): string {
  const percent = vatPercent(ratio);
  return percent === null ? "" : percent.replace(".", lang === "fr" ? "," : ".");
}

/** Saisie vide → `null` ; sinon texte nettoyé. */
export function orNull(value: string): string | null {
  const text = value.trim();
  return text === "" ? null : text;
}

/** Délai en jours : vide → `null`, entier de 0 à 730 → nombre, sinon `undefined` (illisible). */
export function parseDays(value: string): number | null | undefined {
  const text = value.trim();
  if (text === "") return null;
  if (!/^\d{1,3}$/.test(text)) return undefined;
  const days = Number(text);
  return days <= 730 ? days : undefined;
}

const STAMP = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Paris",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Horodatage ISO (UTC) → « 03/11/2026 14:32 » à l'heure de Paris, identique dans les deux langues. */
export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const parts: Record<string, string> = {};
  for (const part of STAMP.formatToParts(date)) parts[part.type] = part.value;
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}

/** Libellé court d'une ligne (code long · produit), repris dans les noms accessibles des contrôles. */
export function lineLabel(line: { longCode: string; product: string }): string {
  return line.product ? `${line.longCode} · ${line.product}` : line.longCode;
}
