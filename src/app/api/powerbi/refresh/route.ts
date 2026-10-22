import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";
import { refreshStatus, triggerRefresh } from "@/lib/integrations/powerbi/refresh";
import { requireEditor, requireUser } from "@/lib/server/session";

export const maxDuration = 60;

async function guard(write = false) {
  try {
    return { user: write ? await requireEditor() : await requireUser() };
  } catch {
    return { response: NextResponse.json({ ok: false, code: "UNAUTHENTICATED" }, { status: 401 }) };
  }
}

/** Demande l'actualisation du modèle sémantique (l'API répond 202 : le suivi se fait par GET). */
export async function POST() {
  const g = await guard(true);
  if (g.response) return g.response;
  const result = await triggerRefresh();
  if (result.ok) {
    try {
      await (await getDb()).insert(auditLog).values({
        actor: g.user.email,
        module: "billing",
        action: "powerbi.refresh",
        entity: "powerbi_dataset",
        after: { requestId: result.requestId, simulated: result.simulated },
      });
    } catch {
      // Le journal ne doit pas masquer une actualisation déjà demandée.
    }
  }
  return NextResponse.json(result, { status: result.ok ? 202 : 200 });
}

/** Dernières actualisations du modèle sémantique. */
export async function GET() {
  const g = await guard();
  if (g.response) return g.response;
  return NextResponse.json(await refreshStatus());
}
