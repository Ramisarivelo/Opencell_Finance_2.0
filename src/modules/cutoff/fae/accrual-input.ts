import { z } from "zod";
import { isIsoDate } from "@/lib/core/dates";
import { D } from "@/lib/core/money";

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

const amount = z.string().regex(/^-?\d{1,14}(\.\d{1,2})?$/, "Montant invalide.");
const optionalText = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .transform((value) => value || null);
const optionalDate = isoDate.nullable();

/**
 * Accruals édités dans le navigateur (toutes les colonnes sont modifiables, des lignes peuvent être
 * ajoutées ou retirées). Le TTC est recalculé ici : HT + TVA, jamais lu du navigateur.
 */
export const accrualLinesInput = z
  .array(
    z.object({
      key: z.string().trim().min(1).max(200),
      endCustomer: optionalText,
      billableCustomer: optionalText,
      shortCode: optionalText,
      longCode: optionalText,
      project: optionalText,
      revenueCategory: optionalText,
      revenueSubCategory: optionalText,
      label: optionalText,
      periodStartDate: optionalDate,
      periodEndDate: optionalDate,
      vatRate: z
        .string()
        .regex(/^\d(\.\d{1,6})?$/, "Taux de TVA invalide.")
        .nullable(),
      baseAmountExVat: amount,
      amountVat: amount,
      account: optionalText,
      delayDays: z.number().int().min(0).max(3650).nullable(),
      invoiceDate: isoDate,
      datePaymentExpected: optionalDate,
    }),
  )
  .min(1, "Aucune ligne à enregistrer.")
  .max(20000)
  .refine((lines) => new Set(lines.map((line) => line.key)).size === lines.length, "Références en double.")
  .transform((lines) =>
    lines.map((line) => ({
      ...line,
      amountIncVat: new D(line.baseAmountExVat).plus(line.amountVat).toFixed(2),
      flags: [] as never[],
    })),
  );
