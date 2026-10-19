import { getLocale } from "next-intl/server";
import { type Format, makeFormat } from "@/lib/core/format";

/** Formats dans la langue de l'interface pour les Server Components async et les Server Actions. */
export async function getFormat(): Promise<Format> {
  return makeFormat((await getLocale()) === "fr" ? "fr" : "en");
}
