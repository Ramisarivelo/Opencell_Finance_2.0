// Garde des pages (convention « proxy » de Next.js 16, ex-middleware).
// Les visiteurs non connectés sont renvoyés vers /login. Les routes /api et
// les Server Actions vérifient elles-mêmes la session (voir requireUser).

import type { NextFetchEvent, NextRequest } from "next/server";
import NextAuth from "next-auth";
import { authConfig } from "./auth.config";

const { auth } = NextAuth(authConfig);

const bypass =
  process.env.AUTH_DEV_BYPASS === "1" && process.env.NODE_ENV !== "production" && !process.env.VERCEL;

const pageGate = auth((req) => {
  const { nextUrl } = req;
  const isAuthed = !!req.auth;
  const onLogin = nextUrl.pathname === "/login";
  if (!isAuthed && !onLogin) {
    const target = new URL("/login", nextUrl);
    if (nextUrl.pathname !== "/") target.searchParams.set("callbackUrl", nextUrl.pathname);
    return Response.redirect(target);
  }
  if (isAuthed && onLogin) return Response.redirect(new URL("/", nextUrl));
  return undefined;
}) as unknown as (
  req: NextRequest,
  event: NextFetchEvent,
) => Response | undefined | Promise<Response | undefined>;

export default function proxy(req: NextRequest, event: NextFetchEvent) {
  if (bypass || req.nextUrl.pathname.startsWith("/api")) return undefined;
  return pageGate(req, event);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|.*\\..*).*)"],
};
