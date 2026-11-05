import { z } from "zod";
import { calculatePaymentDelays } from "@/modules/payment-prediction/calculation";
import { buildPaymentDelayReport } from "@/modules/payment-prediction/client-report";
import { readPredictionDatabaseSource } from "@/modules/payment-prediction/database-source";
import { PredictionJobError, PredictionSourceError } from "@/modules/payment-prediction/errors";
import { jsonResponse, principal, readJson, sameOrigin } from "@/modules/payment-prediction/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Sans date, l'arrêté est la dernière activité réelle de Fact_Revenue (facture ou paiement).
const inputSchema = z.strictObject({ closingDate: z.iso.date().optional() });
const NO_HISTORY = "Aucun paiement historique qualifié à la date d'arrêté.";
const INTERNAL_ERROR = "Le calcul n'a pas pu être effectué. Réessayez plus tard.";

type RouteFailure = { error: string; status: number };

/** Messages d'état des données, sans code technique : ce que l'utilisateur doit faire. */
const SOURCE_MESSAGES: Record<string, { text: string; status: number }> = {
  FACT_REVENUE_MISSING: { text: "Aucun instantané Fact_Revenue n'est stocké.", status: 422 },
  FORECAST_NOT_PUBLISHED: {
    text: "Aucune facturation prévisionnelle n'est publiée à cet arrêté.",
    status: 422,
  },
  SOURCE_CHANGED: { text: "Fact_Revenue a été actualisé pendant la lecture.", status: 409 },
};

function routeFailure(error: unknown): RouteFailure {
  if (error instanceof PredictionSourceError) {
    const known = SOURCE_MESSAGES[error.code];
    if (known) return { error: `${known.text} ${error.solution}`, status: known.status };
    return { error: INTERNAL_ERROR, status: 500 };
  }
  if (error instanceof PredictionJobError) {
    const message =
      error.code === "PREDICTION_UNAUTHENTICATED"
        ? "Votre session a expiré. Reconnectez-vous."
        : error.code === "PREDICTION_ACCESS_DENIED"
          ? "Le calcul est réservé aux utilisateurs autorisés."
          : error.code === "PREDICTION_ORIGIN_REFUSED"
            ? "La requête doit provenir de l'application."
            : error.code === "PREDICTION_BODY_TOO_LARGE"
              ? "La demande est trop volumineuse."
              : error.code === "PREDICTION_CONTENT_TYPE_INVALID"
                ? "Le format de la demande est invalide."
                : error.code === "PREDICTION_BODY_TIMEOUT"
                  ? "La demande a pris trop de temps à être lue. Réessayez."
                  : error.code === "PREDICTION_INPUT_INVALID"
                    ? "La demande est invalide. Vérifiez la date d'arrêté."
                    : INTERNAL_ERROR;
    return { error: message, status: error.status };
  }
  if (error instanceof z.ZodError) return { error: "La date d'arrêté est invalide.", status: 400 };
  if (error instanceof Error && error.message === NO_HISTORY) return { error: NO_HISTORY, status: 422 };
  return { error: INTERNAL_ERROR, status: 500 };
}

export async function POST(request: Request) {
  try {
    await principal("editor");
    sameOrigin(request);
    const input = inputSchema.safeParse(await readJson(request, 4096));
    if (!input.success) return jsonResponse({ error: "La date d'arrêté est invalide." }, 400);

    const source = await readPredictionDatabaseSource(input.data.closingDate);
    const calculation = calculatePaymentDelays(source);
    const report = buildPaymentDelayReport(calculation.predictions);
    return jsonResponse({
      closingDate: calculation.closingDate,
      ...report,
      coverage: source.coverage,
      publicationAuthorized: false,
    });
  } catch (error) {
    const failure = routeFailure(error);
    return jsonResponse({ error: failure.error }, failure.status);
  }
}
