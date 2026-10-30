"use client";
import { CalendarDays, Database, LoaderCircle, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFormat } from "@/i18n/use-format";
import { EMPTY_STATE, PredictionController } from "./controller";
import { closingDate, terminal, type WorkspaceAccess } from "./model";
import { ResultsWorkspace } from "./results-workspace";
import { T15Panel } from "./t15-panel";

export type PredictionWorkspaceProps = { access: WorkspaceAccess; initialRunId?: string };
export function PredictionWorkspace({ access, initialRunId }: PredictionWorkspaceProps) {
  const t = useTranslations("prediction");
  const f = useFormat();
  const id = useId();
  const [month, setMonth] = useState("");
  const [state, setState] = useState(EMPTY_STATE);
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
  const active = !!job && !terminal(job);
  const busy = state.busy !== null;
  const selected = closingDate(month);
  function launch(event: FormEvent) {
    event.preventDefault();
    void controller.current?.launch(month);
  }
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
          <p className="border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
            {t("snapshotNote")}
          </p>
        </section>
      </div>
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
    </div>
  );
}
