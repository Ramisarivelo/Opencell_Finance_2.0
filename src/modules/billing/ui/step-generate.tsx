"use client";
import { Check, CircleAlert, Download, LoaderCircle, Rows3, UploadCloud } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/i18n/use-format";
import { cn } from "@/lib/utils";
import type { ForecastResult } from "../engine/forecast/generate";
import type { ForecastRow } from "../engine/forecast/types";
import { Explorer } from "./explorer";
import type { Edits } from "./explorer-logic";
import type { PublishState, StageState } from "./use-publish";

type Props = {
  result: ForecastResult;
  forecasts: Record<string, ForecastRow[]>;
  edits: Edits;
  onEdits: (edits: Edits) => void;
  scenarioLabels: Record<string, string>;
  /** Raison pour laquelle l'export / la publication est refusé (null = autorisé). */
  blockedReason: string | null;
  busy: boolean;
  onExportAll: () => void;
  onExportScenario: (code: string) => void;
  onPublish: () => void;
  onRefreshOnly: () => void;
  onRetryPublish: () => void;
  publish: PublishState;
  explorerOpen: boolean;
  onToggleExplorer: () => void;
};

function OptionCard({
  icon,
  title,
  description,
  children,
  badge,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
  badge?: ReactNode;
}) {
  return (
    <div className="glass flex flex-col gap-3 p-5" data-float>
      <div className="flex items-start justify-between gap-2">
        <span className="grid size-10 place-items-center rounded-lg bg-brand-tint text-brand-text">
          {icon}
        </span>
        {badge}
      </div>
      <div>
        <h3 className="font-heading text-base font-semibold text-ink">{title}</h3>
        <p className="mt-1 text-[13px] text-muted-foreground">{description}</p>
      </div>
      <div className="mt-auto space-y-2 pt-2">{children}</div>
    </div>
  );
}

function StageIcon({ state }: { state: StageState }) {
  if (state === "done")
    return (
      <span className="grid size-6 place-items-center rounded-full bg-success-tint text-success">
        <Check className="size-3.5" strokeWidth={2.2} />
      </span>
    );
  if (state === "error")
    return (
      <span className="grid size-6 place-items-center rounded-full bg-danger-tint text-destructive">
        <CircleAlert className="size-3.5" strokeWidth={2} />
      </span>
    );
  if (state === "active")
    return (
      <span className="grid size-6 place-items-center rounded-full bg-brand-tint text-brand-text">
        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" strokeWidth={2} />
      </span>
    );
  return <span className="size-6 rounded-full border border-dashed border-border" />;
}

export function StepGenerate(props: Props) {
  const t = useTranslations("billing");
  const f = useFormat();
  const { result, publish, blockedReason } = props;
  const rows = result.metadata.generatedRows;
  const edited = Object.keys(props.edits).length;
  const touched = publish.neon !== "idle";
  const disabled = props.busy || !!blockedReason || rows === 0 || publish.running;

  const refreshLabel = (): string => {
    if (publish.requestError && publish.request === "error")
      return t(`publish.errors.${publish.requestError.code}`);
    if (publish.timedOut) return t("publish.timeline.timedOut");
    if (publish.refresh === "done") return t("publish.timeline.refreshDone");
    if (publish.refresh === "error")
      return publish.refreshEntry?.state === "failed"
        ? t("publish.timeline.refreshFailed")
        : t(`publish.timeline.state.${publish.refreshEntry?.state ?? "failed"}`);
    if (publish.refresh === "active") return t("publish.timeline.refreshRunning");
    return t("publish.timeline.refreshWaiting");
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-3" data-float>
        <div className="glass p-4">
          <p className="text-[13px] text-muted-foreground">{t("generate.rows")}</p>
          <p className="figure text-[28px] leading-tight font-medium text-ink">{f.number(rows, 0)}</p>
        </div>
        <div className="glass p-4">
          <p className="text-[13px] text-muted-foreground">{t("generate.scenarios")}</p>
          <p className="figure text-[28px] leading-tight font-medium text-ink">{result.codes.length}</p>
        </div>
        <div className="glass p-4">
          <p className="text-[13px] text-muted-foreground">{t("generate.edited")}</p>
          <p
            className={cn(
              "figure text-[28px] leading-tight font-medium",
              edited ? "text-brand-text" : "text-ink",
            )}
          >
            {f.number(edited, 0)}
          </p>
        </div>
      </div>
      {blockedReason && (
        <p role="alert" className="glass px-4 py-3 text-sm text-destructive">
          {blockedReason}
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <OptionCard
          icon={<Download className="size-5" strokeWidth={1.8} />}
          title={t("generate.opt1.title")}
          description={t("generate.opt1.description")}
        >
          <Button variant="outline" className="w-full" disabled={disabled} onClick={props.onExportAll}>
            {t("export.button")}
          </Button>
          {result.codes.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("generate.opt1.perScenario")}>
              {result.codes.map((code) => (
                <Button
                  key={code}
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => props.onExportScenario(code)}
                >
                  {code}
                </Button>
              ))}
            </div>
          )}
        </OptionCard>

        <OptionCard
          icon={<UploadCloud className="size-5" strokeWidth={1.8} />}
          title={t("generate.opt2.title")}
          description={t("generate.opt2.description")}
          badge={<Badge variant="brand">{t("generate.recommended")}</Badge>}
        >
          <Button className="w-full" disabled={disabled} onClick={props.onPublish}>
            {publish.running ? t("publish.running") : t("generate.opt2.button")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("publish.quota")}</p>
        </OptionCard>

        <OptionCard
          icon={<Rows3 className="size-5" strokeWidth={1.8} />}
          title={t("generate.opt3.title")}
          description={t("generate.opt3.description")}
          badge={
            edited > 0 ? (
              <Badge variant="brand">{t("generate.opt3.edited", { count: edited })}</Badge>
            ) : undefined
          }
        >
          <Button
            variant="outline"
            className="w-full"
            aria-expanded={props.explorerOpen}
            onClick={props.onToggleExplorer}
          >
            {props.explorerOpen ? t("generate.opt3.close") : t("generate.opt3.button")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("generate.opt3.note")}</p>
        </OptionCard>
      </div>

      {touched && (
        <div className="glass p-5" aria-live="polite" data-float>
          <h3 className="mb-4 font-heading text-base font-semibold text-ink">
            {t("publish.timeline.title")}
          </h3>
          <ol className="space-y-4">
            <li className="flex items-start gap-3">
              <StageIcon state="done" />
              <div>
                <p className="text-sm font-medium text-ink">{t("publish.timeline.generated")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("publish.timeline.generatedDetail", { rows: f.number(rows, 0) })}
                </p>
              </div>
            </li>
            <li className="flex items-start gap-3">
              <StageIcon state={publish.neon} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">{t("publish.timeline.neon")}</p>
                <p
                  className={cn(
                    "text-xs",
                    publish.neon === "error" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {publish.neon === "error"
                    ? t("publish.timeline.neonError", { detail: publish.neonError ?? "" })
                    : publish.neon === "done"
                      ? t("publish.timeline.neonDone", {
                          rows: f.number(publish.total, 0),
                          superseded: publish.superseded,
                        })
                      : t("publish.timeline.neonProgress", {
                          sent: f.number(publish.sent, 0),
                          total: f.number(publish.total, 0),
                        })}
                </p>
                {publish.neon === "active" && (
                  <div
                    className="mt-1.5 h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-border"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={publish.total}
                    aria-valuenow={publish.sent}
                  >
                    <div
                      className="h-full rounded-full bg-brand transition-[width] duration-300"
                      style={{ width: `${publish.total ? (publish.sent / publish.total) * 100 : 0}%` }}
                    />
                  </div>
                )}
                {publish.neon === "error" && (
                  <Button className="mt-2" variant="outline" size="sm" onClick={props.onRetryPublish}>
                    {t("publish.retry")}
                  </Button>
                )}
              </div>
            </li>
            <li className="flex items-start gap-3">
              <StageIcon state={publish.request} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">{t("publish.timeline.request")}</p>
                <p
                  className={cn(
                    "text-xs",
                    publish.request === "error" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {publish.request === "idle"
                    ? t("publish.timeline.requestWaiting")
                    : publish.request === "error"
                      ? t(`publish.errors.${publish.requestError?.code ?? "HTTP"}`)
                      : publish.requestError?.code === "IN_PROGRESS"
                        ? t("publish.errors.IN_PROGRESS")
                        : publish.simulated
                          ? t("publish.timeline.requestSimulated")
                          : t("publish.timeline.requestDone")}
                </p>
                {publish.request === "error" && publish.requestError?.detail && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{publish.requestError.detail}</p>
                )}
              </div>
            </li>
            <li className="flex items-start gap-3">
              <StageIcon state={publish.refresh} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">{t("publish.timeline.refresh")}</p>
                <p
                  className={cn(
                    "text-xs",
                    publish.refresh === "error" ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {refreshLabel()}
                </p>
                {publish.refreshEntry?.error && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{publish.refreshEntry.error}</p>
                )}
              </div>
            </li>
          </ol>
          {publish.neon === "done" &&
            (publish.request === "error" || publish.refresh === "error" || publish.timedOut) && (
              <div className="mt-4 space-y-2 border-t border-border pt-3">
                <p className="text-sm text-ink-2">{t("publish.keptInNeon")}</p>
                <Button variant="outline" size="sm" disabled={props.busy} onClick={props.onRefreshOnly}>
                  {t("publish.retryRefresh")}
                </Button>
              </div>
            )}
          {publish.neon === "done" && publish.request === "idle" && (
            <p className="mt-3 text-sm text-ink-2">{t("publish.keptInNeon")}</p>
          )}
        </div>
      )}

      {props.explorerOpen && (
        <Explorer
          forecasts={props.forecasts}
          edits={props.edits}
          onEdits={props.onEdits}
          scenarioLabels={props.scenarioLabels}
        />
      )}
    </div>
  );
}
