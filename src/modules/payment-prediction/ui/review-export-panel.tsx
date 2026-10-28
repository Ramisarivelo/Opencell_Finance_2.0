"use client";
import { Download, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { type ResultFilters, resultFilterParams } from "../results-contracts";
import { ReviewInputSchema, type ReviewState, ReviewStateSchema } from "../review-contracts";
import { errorMessageKey } from "./errors";

export function ReviewExportPanel({
  jobId,
  runId,
  filters,
  canReview,
}: {
  jobId: string;
  runId: string;
  filters: ResultFilters;
  canReview: boolean;
}) {
  const t = useTranslations("prediction.review"),
    errors = useTranslations("prediction.errors"),
    id = useId();
  const [state, setState] = useState<ReviewState | null>(null),
    [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false),
    [reason, setReason] = useState(""),
    [decision, setDecision] = useState<"APPROVED" | "REJECTED">("APPROVED"),
    [ack, setAck] = useState(false),
    [refresh, setRefresh] = useState(0);
  const epoch = useRef(0),
    active = useRef<AbortController | null>(null),
    lock = useRef(false);
  const retry = useRef<{ key: string; requestId: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh deliberately retries this read-only request.
  useEffect(() => {
    const generation = ++epoch.current,
      controller = new AbortController();
    active.current = controller;
    setState(null);
    setError(null);
    setBusy(true);
    setReason("");
    setAck(false);
    lock.current = false;
    retry.current = null;
    const timer = setTimeout(() => controller.abort(), 20_000);
    void fetch(`/api/prediction/runs/${jobId}/review`, {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        const text = await response.text();
        if (text.length > 100_000) throw new Error("RESPONSE_INVALID");
        const body = JSON.parse(text);
        if (!response.ok) throw new Error(typeof body.code === "string" ? body.code : "RESPONSE_INVALID");
        const parsed = ReviewStateSchema.parse(body);
        if (parsed.jobId !== jobId || parsed.runId !== runId) throw new Error("RESPONSE_INVALID");
        if (epoch.current === generation) setState(parsed);
      })
      .catch((e) => {
        if (epoch.current === generation)
          setError(
            controller.signal.aborted
              ? "NETWORK_FAILURE"
              : e instanceof Error
                ? e.message
                : "RESPONSE_INVALID",
          );
      })
      .finally(() => {
        clearTimeout(timer);
        if (epoch.current === generation) setBusy(false);
      });
    return () => {
      ++epoch.current;
      controller.abort();
      active.current?.abort();
    };
  }, [jobId, runId, refresh]);
  async function action(kind: "review" | "export") {
    if (lock.current || busy || (kind === "review" && !state)) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    const generation = epoch.current,
      controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      if (kind === "review") {
        if (!state) return;
        const payload = {
          expectedReviewId: state.latest?.id ?? null,
          evidenceHash: state.evidenceHash,
          decision,
          reason,
          acknowledgeNoPublication: ack,
        };
        const key = JSON.stringify(payload);
        if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
        const input = ReviewInputSchema.parse({ ...payload, requestId: retry.current.requestId });
        const response = await fetch(`/api/prediction/runs/${jobId}/review`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          signal: controller.signal,
        });
        const text = await response.text();
        if (text.length > 100_000) throw new Error("RESPONSE_INVALID");
        const body = JSON.parse(text);
        if (!response.ok) throw new Error(typeof body.code === "string" ? body.code : "RESPONSE_INVALID");
        const parsed = ReviewStateSchema.parse(body);
        if (parsed.jobId !== jobId || parsed.runId !== runId) throw new Error("RESPONSE_INVALID");
        if (epoch.current === generation) {
          setState(parsed);
          setReason("");
          setAck(false);
          retry.current = null;
        }
      } else {
        const response = await fetch(`/api/prediction/runs/${jobId}/export?${resultFilterParams(filters)}`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) {
          const body = await response.json();
          throw new Error(typeof body.code === "string" ? body.code : "RESPONSE_INVALID");
        }
        if (!response.headers.get("content-type")?.includes("spreadsheetml.sheet"))
          throw new Error("RESPONSE_INVALID");
        const blob = await response.blob();
        if (blob.size > 3_500_000 || !blob.size) throw new Error("RESPONSE_INVALID");
        const exportId = response.headers.get("x-prediction-export-id");
        if (!exportId || !/^[a-f0-9-]{36}$/.test(exportId)) throw new Error("RESPONSE_INVALID");
        if (epoch.current !== generation) return;
        const url = URL.createObjectURL(blob),
          link = document.createElement("a");
        link.href = url;
        link.download = `forecast-brouillon-${exportId}.xlsx`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e) {
      if (epoch.current === generation)
        setError(
          controller.signal.aborted ? "NETWORK_FAILURE" : e instanceof Error ? e.message : "RESPONSE_INVALID",
        );
    } finally {
      clearTimeout(timer);
      if (epoch.current === generation) {
        setBusy(false);
        lock.current = false;
      }
    }
  }
  return (
    <section className="space-y-4 rounded-lg border border-border p-4" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="font-semibold text-ink">
        {t("title")}
      </h3>
      <p className="text-sm text-muted-foreground">{t("boundary")}</p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {errors(errorMessageKey(error))} <code className="text-xs">{error}</code>
        </p>
      )}
      {busy && <output className="block text-sm">{t("busy")}</output>}
      {state && (
        <>
          <p className="text-sm">
            {t("status")}: <strong>{t(`states.${state.status}`)}</strong>
          </p>
          {state.latest && (
            <p className="break-words text-sm text-muted-foreground">
              {state.latest.actor} · {state.latest.createdAt} · {state.latest.reason}
            </p>
          )}
          {canReview ? (
            <fieldset disabled={busy} className="space-y-3">
              <legend className="text-sm font-medium">{t("wholeRun")}</legend>
              <div className="grid gap-3 md:grid-cols-[240px_1fr]">
                <div className="space-y-1">
                  <Label htmlFor={`${id}-decision`}>{t("decision")}</Label>
                  <select
                    id={`${id}-decision`}
                    value={decision}
                    onChange={(e) => setDecision(e.target.value as typeof decision)}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="APPROVED">{t("approve")}</option>
                    <option value="REJECTED">{t("reject")}</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${id}-reason`}>{t("reason")}</Label>
                  <textarea
                    id={`${id}-reason`}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    minLength={10}
                    maxLength={2000}
                    rows={2}
                    className="w-full rounded-md border border-input bg-background p-2 text-sm"
                  />
                </div>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={ack}
                  onChange={(e) => setAck(e.target.checked)}
                  className="mt-1"
                />
                {t("ack")}
              </label>
              <Button
                type="button"
                disabled={!ack || reason.trim().length < 10 || busy}
                onClick={() => void action("review")}
              >
                {t("save")}
              </Button>
            </fieldset>
          ) : (
            <p className="text-sm text-muted-foreground">{t("reader")}</p>
          )}
          <details className="rounded-md border border-border p-3 text-sm">
            <summary className="cursor-pointer">{t("history")}</summary>
            <ul className="mt-3 space-y-3">
              {state.history.map((r) => (
                <li key={r.id} className="break-words">
                  <strong>{t(`states.${r.decision}`)}</strong> · {r.actor} · {r.createdAt}
                  <p>{r.reason}</p>
                </li>
              ))}
            </ul>
            {state.historyTruncated && <p>{t("historyLimit")}</p>}
          </details>
        </>
      )}
      {!state && !busy && <p className="text-sm text-muted-foreground">{t("unavailable")}</p>}
      <p className="text-xs text-muted-foreground">{t("exportHint")}</p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void action("export")}>
        <Download aria-hidden />
        {t("export")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => setRefresh((n) => n + 1)}
      >
        <RefreshCw aria-hidden />
        {t("refresh")}
      </Button>
    </section>
  );
}
