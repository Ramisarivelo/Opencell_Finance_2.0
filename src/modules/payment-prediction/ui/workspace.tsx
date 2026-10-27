"use client";
import { CalendarDays, Database, LoaderCircle, RefreshCw, ShieldAlert, Sparkles } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { useFormat } from "@/i18n/use-format";
import { EMPTY_STATE, PredictionController } from "./controller";
import { errorMessageKey } from "./errors";
import { closingDate, elapsedSeconds, terminal, type WorkspaceAccess } from "./model";
import { ResultsWorkspace } from "./results-workspace";
import { T15Panel } from "./t15-panel";

export type PredictionWorkspaceProps = { access: WorkspaceAccess; initialRunId?: string };
export function PredictionWorkspace({ access, initialRunId }: PredictionWorkspaceProps) {
  const t = useTranslations("prediction");
  const locale = useLocale();
  const f = useFormat();
  const id = useId();
  const [month, setMonth] = useState("");
  const [upload, setUpload] = useState<File | null>(null);
  const [runInput, setRunInput] = useState(initialRunId ?? "");
  const [state, setState] = useState(EMPTY_STATE);
  const [now, setNow] = useState(0);
  const controller = useRef<PredictionController | null>(null);
  const { canRead, canLaunch, canCancel } = access;
  useEffect(() => {
    const current = new PredictionController({ canRead, canLaunch, canCancel, blockers: [] });
    controller.current = current;
    const unsubscribe = current.subscribe(setState);
    if (initialRunId) void current.load(initialRunId); // GET only; never a launch on mount.
    return () => {
      unsubscribe();
      current.dispose();
      if (controller.current === current) controller.current = null;
    };
  }, [canRead, canLaunch, canCancel, initialRunId]);
  const job = state.job;
  const jobId = job?.runId;
  const jobStarted = job?.startedAt;
  const active = !!job && !terminal(job);
  useEffect(() => {
    if (!jobId) return;
    setRunInput(jobId);
    const url = new URL(window.location.href);
    url.searchParams.set("runId", jobId);
    window.history.replaceState(window.history.state, "", url);
  }, [jobId]);
  useEffect(() => {
    if (!jobStarted || !active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [jobStarted, active]);
  const busy = state.busy !== null;
  const selected = closingDate(month);
  const elapsed = job ? elapsedSeconds(job, now || Date.parse(job.updatedAt)) : null;
  const timestamp = (value: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium", timeZone: "UTC" }).format(
      new Date(value),
    );
  function launch(event: FormEvent) {
    event.preventDefault();
    void controller.current?.launch(month);
  }
  function uploadFile(event: FormEvent) {
    event.preventDefault();
    if (upload) void controller.current?.upload(upload, month);
  }
  function load(event: FormEvent) {
    event.preventDefault();
    void controller.current?.load(runInput.trim());
  }
  const error = state.error ?? job?.errorCode;
  return (
    <div className="space-y-6" data-testid="prediction-workspace">
      <PageHeader
        title={t("title")}
        description={t("description")}
        eyebrow={t("eyebrow")}
        actions={
          <>
            <Badge variant="outline">{t("preview")}</Badge>
            <Badge variant="warning">{t("unpublished")}</Badge>
          </>
        }
      />
      {access.blockers.length > 0 && (
        <Alert className="border-warning/25 bg-warning-tint text-warning" role="status">
          <ShieldAlert aria-hidden />
          <AlertTitle>{t("pendingTitle")}</AlertTitle>
          <AlertDescription className="text-warning">{t("pendingBody")}</AlertDescription>
        </Alert>
      )}
      <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <section className="glass min-w-0 space-y-5 p-4 md:p-6" aria-labelledby={`${id}-closing`}>
          <div className="flex items-center gap-2">
            <CalendarDays className="size-4 text-brand-text" aria-hidden />
            <SectionTitle>
              <span id={`${id}-closing`}>{t("closingTitle")}</span>
            </SectionTitle>
          </div>
          <form onSubmit={launch} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor={`${id}-month`}>{t("month")}</Label>
              <Input
                id={`${id}-month`}
                type="month"
                min="2000-01"
                max="2100-12"
                value={month}
                required
                disabled={busy || active}
                aria-describedby={`${id}-month-hint`}
                onChange={(event) => setMonth(event.target.value)}
                className="max-w-xs [color-scheme:light] dark:[color-scheme:dark]"
              />
              <p id={`${id}-month-hint`} className="max-w-xl text-xs leading-relaxed text-muted-foreground">
                {t("monthHint")}
              </p>
              {selected && (
                <p className="figure text-sm text-ink">{t("closingDate", { date: f.date(selected) })}</p>
              )}
            </div>
            {!canCancel && <p className="text-sm text-info">{t("readOnly")}</p>}
            <Button
              type="submit"
              disabled={!canLaunch || !selected || busy || active}
              aria-describedby={`${id}-launch-hint`}
              className="w-full sm:w-auto"
            >
              {state.busy === "launch" ? (
                <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
              ) : (
                <Sparkles aria-hidden />
              )}
              {t(state.busy === "launch" ? "launching" : "launch")}
            </Button>
            <p id={`${id}-launch-hint`} className="text-xs text-muted-foreground">
              {t("launchHint")}
            </p>
          </form>
        </section>
        <section className="glass min-w-0 space-y-3 p-4 md:p-6" aria-labelledby={`${id}-source`}>
          <div className="flex items-center gap-2">
            <Database className="size-4 text-brand-text" aria-hidden />
            <SectionTitle>
              <span id={`${id}-source`}>{t("sourceTitle")}</span>
            </SectionTitle>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium text-ink">{t("sourceName")}</p>
            <Badge variant="info">{t("sourceBadge")}</Badge>
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("sourceBody")}</p>
          <form onSubmit={uploadFile} className="space-y-2 border-t border-border pt-3">
            <Label htmlFor={`${id}-upload`}>Charger un fichier Excel/CSV</Label>
            <Input
              id={`${id}-upload`}
              type="file"
              accept=".xlsx,.csv"
              disabled={busy || active}
              onChange={(event) => setUpload(event.target.files?.[0] ?? null)}
            />
            <Button
              type="submit"
              variant="outline"
              disabled={!canLaunch || !upload || !selected || busy || active}
            >
              {state.busy === "upload" ? "Chargement…" : "Charger et prédire"}
            </Button>
          </form>{" "}
          <p className="border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
            {t("snapshotNote")}
          </p>
        </section>
      </div>
      <section
        className="glass min-w-0 space-y-5 p-4 md:p-6"
        aria-labelledby={`${id}-monitor`}
        aria-busy={busy}
      >
        <SectionTitle>
          <span id={`${id}-monitor`}>{t("monitorTitle")}</span>
        </SectionTitle>
        <form onSubmit={load} className="flex flex-col items-start gap-3 sm:flex-row sm:items-end">
          <div className="w-full min-w-0 space-y-2 sm:max-w-md">
            <Label htmlFor={`${id}-run`}>{t("runLabel")}</Label>
            <Input
              id={`${id}-run`}
              value={runInput}
              onChange={(event) => setRunInput(event.target.value)}
              placeholder={t("runPlaceholder")}
              autoComplete="off"
              spellCheck={false}
              disabled={!canRead || busy}
              required
              className="figure"
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            disabled={!canRead || !runInput.trim() || busy}
            className="w-full sm:w-auto"
          >
            {t(state.busy === "read" ? "opening" : "open")}
          </Button>
        </form>
        {error && (
          <Alert
            variant={state.error || job?.state === "FAILED" ? "destructive" : "default"}
            className={
              !state.error && job?.state === "QUEUED"
                ? "border-warning/25 bg-warning-tint text-warning"
                : undefined
            }
          >
            <AlertTitle>{t(`errors.${errorMessageKey(error)}`)}</AlertTitle>
            <AlertDescription>
              <details className="mt-2">
                <summary className="cursor-pointer text-xs">{t("technical")}</summary>
                <code className="mt-1 block break-all text-xs">{error}</code>
              </details>
            </AlertDescription>
          </Alert>
        )}
        {!job ? (
          <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center">
            <p className="text-sm font-medium text-ink">{t("emptyTitle")}</p>
            <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">{t("emptyBody")}</p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <output className="flex flex-wrap items-center gap-2" aria-live="polite">
                <span className="text-sm text-muted-foreground">{t("state")}</span>
                <Badge
                  variant={job.state === "FAILED" ? "danger" : job.state === "COMPLETED" ? "success" : "info"}
                >
                  {t(`status.${job.state}`)}
                </Badge>
              </output>
              <span className="figure text-xs text-muted-foreground">
                {t("attempts", { attempts: job.attempts, max: job.maxAttempts })}
              </span>
            </div>
            <Progress value={job.progress.percent} aria-label={t("progress")} />
            <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
              <span>{t("steps", { current: job.progress.current, total: job.progress.total })}</span>
              {elapsed !== null && <span className="figure">{t("elapsed", { seconds: elapsed })}</span>}
            </div>
            <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
              <p>{t("jobClosing", { date: f.date(job.closingDate) })}</p>
              <p>{t("updated", { date: timestamp(job.updatedAt) })}</p>
              {job.nextAttemptAt && <p>{t("retryAt", { date: timestamp(job.nextAttemptAt) })}</p>}
            </div>
            {state.stale && (
              <p aria-live="polite" className="text-sm text-warning">
                {t("stale")} {state.pollingStopped && t("pollStopped")}
              </p>
            )}
            {job.state === "COMPLETED" && <p className="text-sm text-success">{t("completed")}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={busy || !canRead}
                onClick={() => {
                  void controller.current?.load(job.runId);
                }}
              >
                <RefreshCw aria-hidden />
                {t("refresh")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={!canCancel || busy || !active}
                onClick={() => {
                  void controller.current?.cancel();
                }}
              >
                {t(state.busy === "cancel" ? "cancelling" : "cancel")}
              </Button>
            </div>
          </div>
        )}
      </section>
      <ResultsWorkspace job={job} canRead={canRead} canReview={canCancel} />
      {canRead && job?.state === "COMPLETED" && (
        <T15Panel
          key={job.runId}
          jobId={job.runId}
          runId={job.preparedRunId ?? job.runId}
          canEdit={canCancel}
          canTechnical={access.canSignTechnical}
        />
      )}
      <details className="glass p-4 text-sm">
        <summary className="cursor-pointer font-medium text-ink">{t("rulesTitle")}</summary>
        <p className="mt-3 max-w-4xl leading-relaxed text-muted-foreground">{t("rulesBody")}</p>
        <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          {access.blockers.includes("MODEL_APPROVAL_PENDING") && <li>{t("modelGate")}</li>}
          {access.blockers.includes("WORKER_TARGET_VALIDATION_PENDING") && <li>{t("workerGate")}</li>}
          {access.blockers.includes("BACKEND_DISABLED") && <li>{t("backendGate")}</li>}
        </ul>
      </details>
    </div>
  );
}
