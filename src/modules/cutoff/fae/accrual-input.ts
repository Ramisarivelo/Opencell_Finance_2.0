import { z } from "zod";
import { isIsoDate } from "@/lib/core/dates";

/** Saisies envoyées par le navigateur pour générer la base Power BI : uniquement des dates. */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isIsoDate, "Date invalide.");

export const accrualGenerationInput = z.object({
  /** Date de facturation des lignes sans saisie propre. */
  invoiceDate: isoDate,
  /** Saisies par ligne, clé = référence de la ligne du grand livre. */
  overrides: z
    .record(
      z.string().max(200),
      z.object({
        invoiceDate: isoDate.nullable().optional(),
        datePaymentExpected: isoDate.nullable().optional(),
      }),
    )
    .refine((value) => Object.keys(value).length <= 20000, "Trop de lignes."),
});
