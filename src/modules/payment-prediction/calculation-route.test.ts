import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ source: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/server/session", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/modules/payment-prediction/database-source", () => ({
  readPredictionDatabaseSource: mocks.source,
}));

import { maxDuration, POST } from "@/app/api/prediction/calculate/route";
import { PredictionSourceError } from "@/modules/payment-prediction/errors";

const editor = { email: "editor@synthetic.example", role: "editor" };
const origin = "https://bios.synthetic.invalid";
const source = {
  closingDate: "2026-03-31",
  historicalInvoices: [
    {
      source: "Legacy" as const,
      invoiceId: "history-1",
      clientId: "acme",
      invoiceDate: "2026-01-01",
      datePaid: "2026-01-11",
      paymentStatus: "Paid" as const,
      revenueCategory: "Software",
      lineCount: 1,
    },
  ],
  forecastEvents: [
    {
      eventId: "event-1",
      scenario: "BC",
      clientId: "acme",
      invoiceId: "forecast-1",
      invoiceDate: "2026-10-01",
      revenueCategory: "Software",
      paymentTerms: "30 jours",
    },
  ],
  coverage: { historyInvoices: 1, forecastEvents: 1 },
  publicationAuthorized: false as const,
};

function post(body: unknown = { closingDate: source.closingDate }, requestOrigin = origin) {
  return new Request(`${origin}/api/prediction/calculate`, {
    method: "POST",
    headers: { origin: requestOrigin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user.mockResolvedValue(editor);
  mocks.source.mockResolvedValue(source);
});

afterEach(() => vi.unstubAllEnvs());

it("calcule depuis la source même si les anciens flags sont désactivés", async () => {
  vi.stubEnv("PAYMENT_PREDICTION_ENABLED", "false");
  vi.stubEnv("PAYMENT_PREDICTION_WORKSPACE_ENABLED", "false");
  const response = await POST(post());
  expect(response.status).toBe(200);
  expect(mocks.source).toHaveBeenCalledWith(source.closingDate);
  expect(await response.json()).toMatchObject({
    closingDate: source.closingDate,
    publicationAuthorized: false,
    rows: [
      {
        clientId: "acme",
        category: "Software",
        delayDays: 10,
        method: "GLOBAL_MEDIAN",
        paymentCount: 1,
      },
    ],
    summary: {
      clientsCovered: 1,
      uniqueEvents: 1,
      globalMedianDelayDays: 10,
      methodCounts: { CLIENT_MEDIAN: 0, CATEGORY_MEDIAN: 0, GLOBAL_MEDIAN: 1 },
    },
  });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(maxDuration).toBe(300);
});

it("sans date d'arrêté, laisse la source choisir la dernière activité réelle", async () => {
  const response = await POST(post({}));
  expect(response.status).toBe(200);
  expect(mocks.source).toHaveBeenCalledWith(undefined);
  expect(await response.json()).toMatchObject({ closingDate: source.closingDate });
});

it.each([
  [null, 401],
  [{ ...editor, role: "viewer" }, 403],
])("refuse les utilisateurs non autorisés avant lecture de la source", async (user, status) => {
  mocks.user.mockResolvedValue(user);
  const response = await POST(post());
  expect(response.status).toBe(status);
  expect(mocks.source).not.toHaveBeenCalled();
  expect(await response.json()).toHaveProperty("error");
});

it("refuse une origine différente sans exposer de code technique", async () => {
  const response = await POST(post(undefined, "https://other.invalid"));
  expect(response.status).toBe(403);
  expect(mocks.source).not.toHaveBeenCalled();
  expect(await response.json()).toEqual({ error: "La requête doit provenir de l'application." });
});

it("rejette une date invalide en français avant toute lecture", async () => {
  const response = await POST(post({ closingDate: "2026-02-30" }));
  expect(response.status).toBe(400);
  expect(mocks.source).not.toHaveBeenCalled();
  expect(await response.json()).toEqual({ error: "La date d'arrêté est invalide." });
});

it("renvoie une erreur métier française si aucun historique global n'est disponible", async () => {
  mocks.source.mockResolvedValue({ ...source, historicalInvoices: [] });
  const response = await POST(post());
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({
    error: "Aucun paiement historique qualifié à la date d'arrêté.",
  });
});

it("masque les détails techniques des erreurs de base", async () => {
  mocks.source.mockRejectedValueOnce(new Error("secret database connection details"));
  const response = await POST(post());
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    error: "Le calcul n'a pas pu être effectué. Réessayez plus tard.",
  });
});

it.each([
  ["FACT_REVENUE_MISSING", 422, "Aucun instantané Fact_Revenue"],
  ["FORECAST_NOT_PUBLISHED", 422, "Aucune facturation prévisionnelle"],
  ["SOURCE_CHANGED", 409, "actualisé pendant la lecture"],
])("explique en français l'état des données (%s) sans code technique", async (code, status, text) => {
  mocks.source.mockRejectedValueOnce(
    new PredictionSourceError(code, "Message interne.", "Relancer l'action."),
  );
  const response = await POST(post());
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error: string };
  expect(body.error).toContain(text);
  expect(body.error).toContain("Relancer l'action.");
  expect(body.error).not.toContain(code);
});
