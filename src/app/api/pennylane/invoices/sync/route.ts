import { z } from "zod";
import { getDb } from "@/lib/db";
import { PennylaneClient, validatePennylaneConfig } from "@/lib/integrations/pennylane/client";
import { InvoiceSyncConflict, syncPennylaneInvoices } from "@/lib/integrations/pennylane/invoice-sync";
import { isValidExportToken, MIN_TOKEN_LENGTH } from "@/lib/integrations/powerbi/export";
import { cronSecret } from "@/lib/server/env";
import { requireEditor } from "@/lib/server/session";

// Chaque appel avance la synchronisation pendant au plus ~4 min, puis rend la main ; l'appel suivant reprend.
export const maxDuration = 300;

const WORK_MS = 240_000;
const NO_STORE = { "Cache-Control": "no-store" };

async function run(full: boolean) {
  const client = new PennylaneClient();
  validatePennylaneConfig(client.config);
  const companyId = (client.config.companyId ?? "").trim();
  const result = await syncPennylaneInvoices(await getDb(), client, {
    companyId,
    full,
    deadline: Date.now() + WORK_MS,
  });
  return {
    complete: result.complete,
    mode: result.mode,
    phase: result.phase,
    scanned: result.run.scanned,
    linesRead: result.run.linesRead,
    customersRead: result.run.customersRead,
    deleted: result.run.deleted,
    stats: result.stats,
  };
}

async function respond(full: boolean) {
  try {
    return Response.json(await run(full), { headers: NO_STORE });
  } catch (error) {
    if (error instanceof InvoiceSyncConflict) {
      return Response.json({ conflict: true, complete: false }, { headers: NO_STORE });
    }
    return Response.json(
      { error: error instanceof Error ? error.message : "Synchronisation Pennylane impossible." },
      { status: 502, headers: NO_STORE },
    );
  }
}

/**
 * Tâche planifiée Vercel (voir `vercel.json`) : synchronisation incrémentale des factures Pennylane vers Neon.
 *
 * EXCEPTION à la règle `requireUser()` : appelée par Vercel, sans session ; protégée par le jeton porteur
 * `CRON_SECRET` (envoyé automatiquement par Vercel), comparé en temps constant. Sans secret : désactivée.
 */
export async function GET(request: Request) {
  const secret = cronSecret();
  if (!secret) return Response.json({ code: "CRON_DISABLED" }, { status: 503, headers: NO_STORE });
  // Un secret trop court serait refusé à chaque appel sans explication : signalé comme mal configuré.
  if (secret.length < MIN_TOKEN_LENGTH) {
    return Response.json(
      {
        code: "CRON_SECRET_TOO_SHORT",
        error: `CRON_SECRET doit compter au moins ${MIN_TOKEN_LENGTH} caractères.`,
      },
      { status: 503, headers: NO_STORE },
    );
  }
  if (!isValidExportToken(request.headers.get("authorization"), secret)) {
    return Response.json({ code: "UNAUTHORIZED" }, { status: 401, headers: NO_STORE });
  }
  return respond(false);
}

const body = z.object({ full: z.boolean().optional() });

/** Lancement manuel par un éditeur (ex. resynchronisation complète) ; à rappeler tant que `complete` est faux. */
export async function POST(request: Request) {
  try {
    await requireEditor();
  } catch (error) {
    // Pas de session : 401 ; session en lecture seule : 403 (et non une erreur 500).
    const message = error instanceof Error ? error.message : "Accès refusé.";
    const signedOut = message.startsWith("Session expirée");
    return Response.json({ error: message }, { status: signedOut ? 401 : 403, headers: NO_STORE });
  }
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return Response.json({ error: "Origine refusée." }, { status: 403, headers: NO_STORE });
  }
  const input = body.safeParse(await request.json().catch(() => ({})));
  if (!input.success)
    return Response.json({ error: "Requête invalide." }, { status: 400, headers: NO_STORE });
  return respond(Boolean(input.data.full));
}
