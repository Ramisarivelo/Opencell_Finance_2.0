import { useLocale } from "next-intl";
import { type Format, makeFormat } from "@/lib/core/format";

/** Formats (nombres, montants, dates, mois) dans la langue de l'interface — composants client ET serveur sync. */
export function useFormat(): Format {
  return makeFormat(useLocale() === "fr" ? "fr" : "en");
}
