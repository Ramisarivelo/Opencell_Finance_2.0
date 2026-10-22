"use server";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { todayParis } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { requireEditor, requireUser } from "@/lib/server/session";
import { fixtureBackend, overdueFixtureEnabled, overdueSetup, resetFixtureBackend } from "./config";
import { errorText } from "./errors";
import { loadOverdueView } from "./queries";
import { loadInvoiceHistory, ValidationConflict, validatePaymentDates } from "./validation";

/** Données de la page. Les erreurs métier sont renvoyées (les messages des exceptions sont masqués en production). */
export async function overdueState() {
  await requireUser();
  const setup = overdueSetup();
  const view = setup.companyId
    ? await loadOverdueView(await getDb(), setup.companyId, todayParis())
    : {
        rows: [],
        sync: { lastSyncAt: null, lastFullSyncAt: null, lastStats: null, running: false, error: null },
      };
  return { setup, ...view, today: todayParis(), serverNow: Date.now() };
}

const itemSchema = z.object({
  invoiceId: z.string().regex(/^\d+$/),
  expectedDate: z.iso.date(),
  expectedRevision: z.number().int().nonnegative(),
  origin: z.enum(["manual", "rule"]),
  ruleDays: z.number().int().nonnegative().nullable(),
});

export type ValidateOutcome =
  | { ok: true; validated: number; unchanged: number; paymentRows: number }
  | { ok: false; conflict: boolean; error: string };

/** Valide des dates attendues : écriture immédiate dans la table lue par Power BI. */
export async function validateOverdue(items: z.input<typeof itemSchema>[]): Promise<ValidateOutcome> {
  const user = await requireEditor();
  const t = await getTranslations("overdue");
  const setup = overdueSetup();
  if (!setup.companyId) return { ok: false, conflict: false, error: t("errors.notConfigured") };
  try {
    const parsed = z.array(itemSchema).min(1).max(2000).parse(items);
    const result = await validatePaymentDates(await getDb(), {
      companyId: setup.companyId,
      items: parsed,
      actor: user.email,
    });
    return {
      ok: true,
      validated: result.validated,
      unchanged: result.unchanged,
      paymentRows: result.paymentRows,
    };
  } catch (error) {
    // Texte produit dans la langue de l'utilisateur ; les autres erreurs restent génériques.
    return {
      ok: false,
      conflict: error instanceof ValidationConflict,
      error: errorText(t, error, t("errors.validationFailed")),
    };
  }
}

export async function invoiceHistory(invoiceId: string) {
  await requireUser();
  const setup = overdueSetup();
  if (!setup.companyId) return [];
  return loadInvoiceHistory(await getDb(), setup.companyId, z.string().regex(/^\d+$/).parse(invoiceId));
}

/** Scénarios du faux Pennylane (développement uniquement). */
export async function simulatePennylane(action: "new" | "paid" | "partial" | "reset") {
  await requireEditor();
  if (!overdueFixtureEnabled()) throw new Error("Indisponible.");
  const backend = fixtureBackend();
  if (action === "reset") {
    resetFixtureBackend();
    return;
  }
  const ids = [...backend.invoices.keys()];
  const open = ids.filter((id) => backend.invoices.get(id)?.raw.status === "late");
  if (action === "new") {
    const today = todayParis();
    const { addDays } = await import("@/lib/core/dates");
    backend.addInvoice({
      customerId: 102,
      issued: addDays(today, -20),
      due: addDays(today, -1),
      lines: [
        ["2400", "400"],
        ["1200", "200"],
      ],
    });
  } else if (action === "paid" && open.length > 0) {
    backend.markPaid(open[Math.floor(open.length / 2)]);
  } else if (action === "partial" && open.length > 0) {
    const id = open[0];
    const remaining = Number(backend.invoices.get(id)?.raw.remaining_amount_with_tax ?? 0);
    backend.setRemaining(id, String(Math.round(remaining / 2)));
  }
}
