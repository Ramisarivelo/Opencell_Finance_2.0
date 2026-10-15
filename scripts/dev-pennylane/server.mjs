// Faux Pennylane API pour le développement local UNIQUEMENT.
//
//   MOCK_PENNYLANE=1 node scripts/dev-pennylane/server.mjs
//
// Puis dans .env.local :
//   PENNYLANE_BASE_URL=http://127.0.0.1:4010/api/external/v2
//   PENNYLANE_API_TOKEN=mock  PENNYLANE_COMPANY_ID=mock-company  PENNYLANE_ENV=sandbox
//
// Ce serveur n'est ni importé par l'application ni déployé : il refuse de démarrer sans
// l'indicateur explicite MOCK_PENNYLANE=1 et sur Vercel.
import { createServer } from "node:http";
import { FakePennylane } from "./api.ts";

if (process.env.VERCEL || process.env.NODE_ENV === "production") {
  console.error("Le faux Pennylane ne doit jamais tourner en production ou sur Vercel.");
  process.exit(1);
}
if (process.env.MOCK_PENNYLANE !== "1") {
  console.error("Définissez MOCK_PENNYLANE=1 pour démarrer le faux Pennylane (développement local).");
  process.exit(1);
}

const port = Number(process.env.MOCK_PENNYLANE_PORT ?? 4010);
const latency = Number(process.env.MOCK_LATENCY_MS ?? 60);
const api = new FakePennylane({
  rateLimit: process.env.MOCK_RATE_LIMIT === "1" ? { max: 25, windowMs: 5000 } : undefined,
});

createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
  let raw = "";
  request.on("data", (chunk) => {
    raw += chunk;
  });
  request.on("end", () => {
    const authorized =
      request.headers.authorization === `Bearer ${process.env.MOCK_PENNYLANE_TOKEN ?? "mock"}`;
    setTimeout(() => {
      if (url.pathname === "/__stats") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ total: api.requests.length, byPath: api.countByPath() }));
        return;
      }
      if (!authorized) {
        response.writeHead(401, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const result = api.handle(
        request.method ?? "GET",
        url.pathname,
        Object.fromEntries(url.searchParams),
        raw ? JSON.parse(raw) : undefined,
      );
      response.writeHead(result.status, { "Content-Type": "application/json", ...(result.headers ?? {}) });
      response.end(JSON.stringify(result.body));
    }, latency);
  });
}).listen(port, "127.0.0.1", () => {
  console.log(`Faux Pennylane sur http://127.0.0.1:${port}/api/external/v2 (latence ${latency} ms)`);
});
