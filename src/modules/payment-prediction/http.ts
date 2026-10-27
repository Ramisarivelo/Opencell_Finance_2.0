import "server-only";
import { z } from "zod";
import { hasRole, type Role } from "@/lib/core/roles";
import { getCurrentUser } from "@/lib/server/session";
import { PredictionJobError, PredictionSourceError } from "./errors";
import type { PredictionPrincipal } from "./service";

export type ApiFailure = {
  status: "BLOCKED";
  code: string;
  publicationAuthorized: false;
};

export function failure(error: unknown): { body: ApiFailure; status: number } {
  if (error instanceof PredictionSourceError)
    return {
      body: { status: "BLOCKED", code: error.code, publicationAuthorized: false },
      status: 400,
    };
  if (error instanceof PredictionJobError)
    return {
      body: { status: "BLOCKED", code: error.code, publicationAuthorized: false },
      status: error.status,
    };
  if (error instanceof z.ZodError)
    return {
      body: { status: "BLOCKED", code: "PREDICTION_INPUT_INVALID", publicationAuthorized: false },
      status: 400,
    };
  return {
    body: { status: "BLOCKED", code: "PREDICTION_INTERNAL_ERROR", publicationAuthorized: false },
    status: 500,
  };
}

export async function principal(minimum: Role = "viewer"): Promise<PredictionPrincipal> {
  const user = await getCurrentUser();
  if (!user) throw new PredictionJobError("PREDICTION_UNAUTHENTICATED", "Session requise.", 401);
  if (!hasRole(user.role, minimum))
    throw new PredictionJobError("PREDICTION_ACCESS_DENIED", "Accès refusé.", 403);
  return { email: user.email, role: user.role };
}

export function sameOrigin(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new PredictionJobError("PREDICTION_ORIGIN_REFUSED", "Origine refusée.", 403);
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > maxBytes)
    throw new PredictionJobError("PREDICTION_BODY_TOO_LARGE", "Corps trop volumineux.", 413);
  const type = (request.headers.get("content-type")?.toLowerCase() ?? "").split(";")[0].trim();
  if (type !== "application/json" && !/^application\/[a-z0-9.+-]+\+json$/.test(type))
    throw new PredictionJobError("PREDICTION_CONTENT_TYPE_INVALID", "JSON attendu.", 415);
  const reader = request.body?.getReader();
  if (!reader) throw new PredictionJobError("PREDICTION_INPUT_INVALID", "Corps absent.", 400);
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PredictionJobError("PREDICTION_BODY_TIMEOUT", "Lecture trop lente.", 408));
      void reader.cancel().catch(() => {});
    }, 5_000);
  });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new PredictionJobError("PREDICTION_BODY_TOO_LARGE", "Corps trop volumineux.", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  text += decoder.decode();
  if (!text.trim()) throw new PredictionJobError("PREDICTION_INPUT_INVALID", "Corps absent.", 400);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PredictionJobError("PREDICTION_INPUT_INVALID", "JSON invalide.", 400);
  }
}

/** Authenticated progress is never cached by a browser, CDN or reverse proxy. */
export function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", Vary: "Cookie", "X-Content-Type-Options": "nosniff" },
  });
}
