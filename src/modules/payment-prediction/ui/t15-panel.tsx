"use client";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { SectionTitle } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFormat } from "@/i18n/use-format";
import { type MonitoringView, MonitoringViewSchema } from "../t15-contracts";
import { errorMessageKey } from "./errors";

export function T15Panel({
  jobId,
  runId,
  canEdit,
  canTechnical = false,
}: {
  jobId: string;
  runId: string;
  canEdit: boolean;
  canTechnical?: boolean;
}) {
  const t = useTranslations("prediction.monitoring"),
    errorT = useTranslations("prediction.errors"),
    format = useFormat(),
    id = useId();
  const [data, setData] = useState<MonitoringView | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1),
    [refresh, setRefresh] = useState(0),
    [observationJob, setObservationJob] = useState(""),
    [statement, setStatement] = useState(""),
    [ack, setAck] = useState(false);
  const epoch = useRef(0),
    lock = useRef(false),
    controller = useRef<AbortController | null>(null),
    retry = useRef<{ key: string; requestId: string } | null>(null);
  const base = `/api/prediction/runs/${jobId}/monitoring`;
  const code = (value: string) => (t.has(`codes.${value}`) ? t(`codes.${value}`) : value);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly retries a read-only request.
  useEffect(() => {
    const generation = ++epoch.current,
      abort = new AbortController();
    controller.current = abort;
    lock.current = false;
    setData(null);
    setError(null);
    setBusy(true);
    const timer = setTimeout(() => abort.abort(), 20000);
    void fetch(`${base}?page=${page}&pageSize=50`, {
      signal: abort.signal,
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (response) => {
        const text = await response.text();
        if (text.length > 512000) throw new Error("RESPONSE_INVALID");
        const body = JSON.parse(text);
        if (!response.ok) throw new Error(typeof body.code === "string" ? body.code : "RESPONSE_INVALID");
        const parsed = MonitoringViewSchema.parse(body);
        if (parsed.jobId !== jobId || parsed.runId !== runId) throw new Error("RESPONSE_INVALID");
        if (epoch.current === generation) setData(parsed);
      })
      .catch((e) => {
        if (epoch.current === generation)
          setError(
            abort.signal.aborted ? "NETWORK_FAILURE" : e instanceof Error ? e.message : "RESPONSE_INVALID",
          );
      })
      .finally(() => {
        clearTimeout(timer);
        if (epoch.current === generation) setBusy(false);
      });
    return () => {
      ++epoch.current;
      abort.abort();
      controller.current?.abort();
    };
  }, [base, jobId, runId, page, refresh]);
  async function action(kind: "register" | "reconcile" | "TECHNICAL" | "BUSINESS") {
    if (lock.current || busy || !data) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    const generation = epoch.current,
      abort = new AbortController();
    controller.current = abort;
    const timer = setTimeout(() => abort.abort(), 60000);
    try {
      let body: Record<string, unknown> = { acknowledgeNoPublication: true };
      if (kind === "reconcile")
        body = { ...body, observationJobId: z.uuid().parse(observationJob.trim()), links: [] };
      if (kind === "TECHNICAL" || kind === "BUSINESS") {
        if (!ack || !data.latestBatch || statement.trim().length < 10)
          throw new Error("PREDICTION_INPUT_INVALID");
        body = {
          ...body,
          batchId: data.latestBatch.id,
          reportHash: data.latestBatch.reportHash,
          kind,
          statement: statement.trim(),
        };
      }
      if (kind !== "register") {
        const key = JSON.stringify([kind, body]);
        if (retry.current?.key !== key) retry.current = { key, requestId: crypto.randomUUID() };
        body.requestId = retry.current.requestId;
      }
      const endpoint = kind === "TECHNICAL" || kind === "BUSINESS" ? "sign" : kind;
      const response = await fetch(`${base}/${endpoint}`, {
        method: "POST",
        signal: abort.signal,
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      if (text.length > 512000) throw new Error("RESPONSE_INVALID");
      const received = JSON.parse(text);
      if (!response.ok)
        throw new Error(typeof received.code === "string" ? received.code : "RESPONSE_INVALID");
      const parsed = MonitoringViewSchema.parse(received);
      if (parsed.jobId !== jobId || parsed.runId !== runId) throw new Error("RESPONSE_INVALID");
      if (epoch.current === generation) {
        setData(parsed);
        setPage(1);
        setAck(false);
        setStatement("");
        retry.current = null;
      }
    } catch (e) {
      if (epoch.current === generation)
        setError(
          abort.signal.aborted ? "NETWORK_FAILURE" : e instanceof Error ? e.message : "RESPONSE_INVALID",
        );
    } finally {
      clearTimeout(timer);
      if (epoch.current === generation) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  const metric = (v: number | null) => (v === null ? t("missing") : format.number(v, 2));
  const batch = data?.latestBatch;
  return (
    <section className="glass min-w-0 space-y-4 p-4 md:p-6" aria-labelledby={`${id}-title`}>
      <SectionTitle>
        <span id={`${id}-title`}>{t("title")}</span>
      </SectionTitle>
      <p className="text-sm text-muted-foreground">{t("boundary")}</p>
      {busy && <output className="block text-sm">{t("loading")}</output>}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t.has(`codes.${error}`) ? code(error) : errorT(errorMessageKey(error))}{" "}
          <code className="text-xs">{error}</code>
        </p>
      )}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {(
              [
                ["prospective", data.prospectiveClosures],
                ["signed", data.signedMatureClosures],
                ["three", data.threeConsecutiveClosuresReady ? t("yes") : t("no")],
              ] as const
            ).map(([label, value]) => (
              <div className="rounded-md border border-border bg-secondary p-3" key={label}>
                <p className="text-xs text-muted-foreground">{t(label)}</p>
                <p className="figure mt-1 font-semibold">{value}</p>
              </div>
            ))}
          </div>
          <p className="text-sm">
            {t("register")}:{" "}
            <strong>
              {data.register ? t(data.register.mode === "REPLAY" ? "replay" : "candidate") : t("absent")}
            </strong>
            {data.register && ` · ${data.register.createdAt}`}
          </p>
          {data.blockers.length > 0 && (
            <div className="rounded-lg border border-border p-3 text-sm">
              <p className="font-medium">{t("blockers", { count: data.blockers.length })}</p>
              <ul className="mt-2 list-inside list-disc space-y-1">
                {data.blockers.slice(0, 5).map((c) => (
                  <li key={c}>{code(c)}</li>
                ))}
              </ul>
              {data.blockers.length > 5 && (
                <details className="mt-3">
                  <summary className="cursor-pointer">{t("details")}</summary>
                  <ul className="mt-2 list-inside list-disc space-y-1">
                    {data.blockers.slice(5).map((c) => (
                      <li key={c}>{code(c)}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          {canEdit && (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <Button
                type="button"
                variant="outline"
                disabled={busy || !data.protocolConfigured || !!data.register}
                onClick={() => void action("register")}
              >
                {t("freeze")}
              </Button>
              <p className="text-xs text-muted-foreground">{t("freezeHint")}</p>
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-64 flex-1 space-y-1">
                  <Label htmlFor={`${id}-observation`}>{t("observationJob")}</Label>
                  <Input
                    id={`${id}-observation`}
                    value={observationJob}
                    onChange={(e) => setObservationJob(e.target.value)}
                    disabled={busy}
                    placeholder="UUID"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={
                    busy ||
                    !data.register ||
                    !data.protocolConfigured ||
                    !z.uuid().safeParse(observationJob.trim()).success
                  }
                  onClick={() => void action("reconcile")}
                >
                  {t("reconcile")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t("reconcileHint")}</p>
            </div>
          )}
          {batch && (
            <>
              <p className="figure break-all text-xs text-muted-foreground">
                {t("asOf")}: {batch.asOfDate} · {t("batch")}: {batch.id}
              </p>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {(
                  [
                    ["paid", batch.summary.matchedPaid],
                    ["open", batch.summary.matchedOpen],
                    ["unobserved", batch.summary.forecastNotObserved],
                    ["review", batch.summary.review],
                    ["mae", metric(batch.summary.maeDays)],
                    ["bias", metric(batch.summary.biasDays)],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="rounded-md bg-secondary p-3">
                    <p className="text-xs text-muted-foreground">{t(label)}</p>
                    <p className="figure font-semibold">{value}</p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t("metricHint")}</p>
              <details className="rounded-md border border-border p-3 text-sm">
                <summary className="cursor-pointer">{t("horizons")}</summary>
                <ul className="mt-3 space-y-2">
                  {batch.summary.horizons.map((h) => (
                    <li key={h.days}>
                      {t("horizon", {
                        days: h.days,
                        mature: h.matureEvents,
                        paid: h.observedPaid,
                        open: h.openCensored,
                      })}{" "}
                      · MAE {metric(h.maeDays)} · {t("bias")} {metric(h.biasDays)}
                    </li>
                  ))}
                </ul>
              </details>
              {/* Événement / client et facture / méthode regroupés : le tableau tient dans la largeur. */}
              <div className="overflow-x-clip">
                <table className="data-table text-xs">
                  <caption className="pb-2 text-left text-muted-foreground">{t("tableCaption")}</caption>
                  <thead>
                    <tr>
                      <th>
                        {t("columns.event")}
                        <span className="block font-normal">{t("columns.client")}</span>
                      </th>
                      <th>{t("columns.status")}</th>
                      <th>
                        {t("columns.invoice")}
                        <span className="block font-normal">{t("columns.method")}</span>
                      </th>
                      <th className="text-right">{t("columns.estimated")}</th>
                      <th className="text-right">{t("columns.observed")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.eventId}>
                        <td>
                          <span className="figure block break-all">{r.eventId}</span>
                          <span className="block text-muted-foreground">{r.clientId}</span>
                        </td>
                        <td>
                          {t(`statuses.${r.status}`)}
                          <details>
                            <summary className="cursor-pointer">{t("details")}</summary>
                            <ul>
                              {r.reasonCodes.map((c) => (
                                <li key={c}>{code(c)}</li>
                              ))}
                            </ul>
                            {r.linkReason && <p>{r.linkReason}</p>}
                          </details>
                        </td>
                        <td>
                          <span className="block">{r.matchedInvoiceId ?? t("missing")}</span>
                          <span className="block text-muted-foreground">{r.matchMethod ?? t("missing")}</span>
                        </td>
                        <td className="figure text-right">
                          {r.predictedDatePaymentExpected ?? t("missing")}
                        </td>
                        <td className="figure text-right">{r.observedPaidDate ?? t("missing")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs">
                  {t("page", {
                    page: data.pagination.page,
                    pages: data.pagination.totalPages,
                    rows: data.pagination.totalRows,
                  })}
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || data.pagination.page <= 1}
                    onClick={() => setPage(data.pagination.page - 1)}
                  >
                    {t("previous")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || data.pagination.page >= data.pagination.totalPages}
                    onClick={() => setPage(data.pagination.page + 1)}
                  >
                    {t("next")}
                  </Button>
                </div>
              </div>
              <details className="rounded-md border border-border p-3 text-sm">
                <summary className="cursor-pointer">{t("signatures")}</summary>
                <ul className="mt-3 space-y-2">
                  {batch.signatures.map((s) => (
                    <li key={s.kind}>
                      {s.kind} · {s.actor} · {s.createdAt}
                      <p>{s.statement}</p>
                    </li>
                  ))}
                </ul>
              </details>
              {canEdit && (
                <fieldset
                  disabled={
                    busy ||
                    batch.summary.blockers.length > 0 ||
                    data.register?.mode !== "PROSPECTIVE_CANDIDATE"
                  }
                  className="space-y-3 rounded-md border border-border p-3"
                >
                  <legend className="text-sm font-medium">{t("signTitle")}</legend>
                  <Label htmlFor={`${id}-statement`}>{t("statement")}</Label>
                  <textarea
                    id={`${id}-statement`}
                    value={statement}
                    onChange={(e) => setStatement(e.target.value)}
                    minLength={10}
                    maxLength={2000}
                    rows={2}
                    className="w-full rounded-md border border-input bg-background p-2 text-sm"
                  />
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                    {t("ack")}
                  </label>
                  <div className="flex flex-wrap gap-3">
                    {canTechnical && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={
                          !ack ||
                          statement.trim().length < 10 ||
                          batch.signatures.some((s) => s.kind === "TECHNICAL")
                        }
                        onClick={() => void action("TECHNICAL")}
                      >
                        {t("signTechnical")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        !ack ||
                        statement.trim().length < 10 ||
                        !batch.signatures.some((s) => s.kind === "TECHNICAL") ||
                        batch.signatures.some((s) => s.kind === "BUSINESS")
                      }
                      onClick={() => void action("BUSINESS")}
                    >
                      {t("signBusiness")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("signHint")}</p>
                </fieldset>
              )}
            </>
          )}
        </>
      )}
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
