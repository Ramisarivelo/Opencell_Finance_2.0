import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { todayParis } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { requireEditor } from "@/lib/server/session";
import { createReader, overdueSetup } from "@/modules/overdue/config";
import { errorText } from "@/modules/overdue/errors";
import { refreshDue } from "@/modules/overdue/row-state";
import { syncOnce } from "@/modules/overdue/sync";
import { getSyncState, SyncConflict } from "@/modules/overdue/sync-store";

export const maxDuration = 300;

const bodySchema = z.object({
  /** Resynchronisation complète (remplace une exécution en cours). */
  full: z.boolean().optional(),
  /** Poursuit l'exécution en cours (lots suivants). */
  resume: z.boolean().optional(),
  /** Chargement de la page : ne synchronise que si la dernière synchronisation est ancienne. */
  auto: z.boolean().optional(),
});

/**
 * Un lot de synchronisation Pennylane. Le navigateur rappelle la route (avec
 * `resume`) jusqu'à `complete`. Chaque lot reste largement sous `maxDuration`.
 */
export async function POST(request: Request) {
  const user = await requireEditor();
  const t = await getTranslations("overdue");
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: t("errors.originRefused") }, { status: 403 });
  try {
    const input = bodySchema.parse(await request.json().catch(() => ({})));
    const setup = overdueSetup();
    if (!setup.companyId)
      throw new Error(
        setup.errorCode === "credentials"
          ? t("errors.credentials")
          : (setup.error ?? t("errors.notConfigured")),
      );
    const db = await getDb();
    if (input.auto && !input.resume) {
      const state = await getSyncState(db, setup.companyId);
      const lastSyncAt = state?.lastSyncAt?.toISOString() ?? null;
      if (state?.status === "running" || !refreshDue(lastSyncAt, Date.now())) {
        return Response.json({ skipped: true, complete: true });
      }
    }
    const result = await syncOnce(db, createReader(), {
      companyId: setup.companyId,
      actor: user.email,
      today: todayParis(),
      full: input.full,
      resume: input.resume,
      budget: { maxPages: 5, maxInvoices: 15, deadline: Date.now() + 45_000 },
    });
    return Response.json({
      complete: result.complete,
      mode: result.run?.mode ?? null,
      phase: result.run?.phase ?? "complete",
      scanned: result.run?.scanned ?? 0,
      done: result.run?.nextKeep ?? 0,
      total: result.run?.keep.length ?? 0,
      stats: result.stats,
    });
  } catch (e) {
    if (e instanceof SyncConflict) return Response.json({ conflict: true, complete: false });
    return Response.json(
      { error: errorText(t, e, e instanceof Error && e.message ? e.message : t("errors.syncFailed")) },
      { status: 400 },
    );
  }
}
