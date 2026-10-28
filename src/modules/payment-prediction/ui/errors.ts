export function errorMessageKey(code: string): string {
  if (["PREDICTION_REVIEW_STALE", "PREDICTION_REVIEW_CONFLICT"].includes(code)) return "reviewStale";
  if (code === "PREDICTION_REPORT_TOO_LARGE") return "reportTooLarge";
  if (code === "PREDICTION_RESULTS_NOT_READY") return "resultsNotReady";
  if (code === "PREDICTION_RESULTS_INCONSISTENT") return "resultsInconsistent";
  if (code === "HTTP_429") return "retry";
  if (code === "INVALID_MONTH") return "invalidMonth";
  if (code === "INVALID_RUN_ID") return "invalidId";
  if (["LAUNCH_BLOCKED", "PREDICTION_MODULE_DISABLED"].includes(code)) return "blocked";
  if (code === "PREDICTION_ACCESS_DENIED" || code === "PREDICTION_ORIGIN_REFUSED") return "denied";
  if (code === "PREDICTION_UNAUTHENTICATED") return "session";
  if (code === "PREDICTION_JOB_NOT_FOUND") return "notFound";
  if (["NETWORK_UNAVAILABLE", "NETWORK_FAILURE", "ENGINE_TIMEOUT"].includes(code)) return "network";
  if (code === "RESPONSE_INVALID" || code === "ENGINE_RESPONSE_INVALID") return "response";
  if (/APPROVAL|MANIFEST|ENGINE_CODE|ENGINE_ENVIRONMENT|REFERENCE_|BUNDLE_|ARTIFACT_/.test(code))
    return "approval";
  if (code.includes("CONFIGUR") || code === "WORKER_SHARED_DATABASE_REQUIRED") return "configuration";
  if (code === "PREDICTION_JOB_TERMINAL") return "terminal";
  if (code === "FACT_REVENUE_MISSING") return "factRevenueMissing";
  if (code === "FORECAST_NOT_PUBLISHED") return "forecastNotPublished";
  if (/^(HTTP_|DAX_|REFRESH_|TRUNCATED_|SOURCE_)/.test(code)) return "source";
  return "unknown";
}
