import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { auditLog } from "@/lib/db/schema";
import {
  EXPORT_DATASETS,
  fetchExportPage,
  isValidExportToken,
  MAX_BODY_BYTES,
  parsePageRequest,
} from "@/lib/integrations/powerbi/export";
import { powerbiExportToken } from "@/lib/server/env";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Export JSON paginé d'une vue pour Power BI (connecteur Web, port 443).
 *
 * EXCEPTION à la règle `requireUser()` : ce point d'accès est appelé par Power BI, sans session
 * Microsoft ; il est protégé par un jeton porteur (`POWERBI_EXPORT_TOKEN`) comparé en temps constant.
 * Sans jeton configuré, il est désactivé. Lecture seule, liste blanche de vues (voir `EXPORT_DATASETS`).
 */
export async function GET(request: Request, { params }: { params: Promise<{ dataset: string }> }) {
  const token = powerbiExportToken();
  if (!token) {
    return NextResponse.json({ ok: false, code: "EXPORT_DISABLED" }, { status: 503, headers: NO_STORE });
  }
  if (!isValidExportToken(request.headers.get("authorization"), token)) {
    return NextResponse.json(
      { ok: false, code: "UNAUTHORIZED" },
      { status: 401, headers: { ...NO_STORE, "WWW-Authenticate": "Bearer" } },
    );
  }
  const { dataset: name } = await params;
  const dataset = Object.hasOwn(EXPORT_DATASETS, name) ? EXPORT_DATASETS[name] : undefined;
  if (!dataset) {
    return NextResponse.json(
      { ok: false, code: "UNKNOWN_DATASET", datasets: Object.keys(EXPORT_DATASETS) },
      { status: 404, headers: NO_STORE },
    );
  }
  const page = parsePageRequest(new URL(request.url).searchParams);
  if (!page) {
    return NextResponse.json({ ok: false, code: "BAD_PAGE" }, { status: 400, headers: NO_STORE });
  }
  try {
    const db = await getDb();
    const result = await fetchExportPage(db, dataset, page);
    const body = JSON.stringify({ dataset: name, offset: page.offset, count: result.rows.length, ...result });
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      return NextResponse.json({ ok: false, code: "PAGE_TOO_LARGE" }, { status: 413, headers: NO_STORE });
    }
    if (page.offset === 0) {
      try {
        await db.insert(auditLog).values({
          actor: "powerbi-export",
          module: "powerbi",
          action: "export.read",
          entity: name,
          after: { limit: page.limit },
        });
      } catch {
        // Le journal ne doit pas empêcher la lecture.
      }
    }
    return new Response(body, { headers: { "Content-Type": "application/json", ...NO_STORE } });
  } catch (error) {
    // 42P01 : vue absente (migrations non appliquées).
    const missing =
      (error as { code?: string; cause?: { code?: string } }).code === "42P01" ||
      (error as { cause?: { code?: string } }).cause?.code === "42P01";
    return NextResponse.json(
      { ok: false, code: missing ? "VIEW_MISSING" : "EXPORT_FAILED" },
      { status: missing ? 503 : 500, headers: NO_STORE },
    );
  }
}
