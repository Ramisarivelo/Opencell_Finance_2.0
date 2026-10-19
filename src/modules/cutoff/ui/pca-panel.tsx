"use client";
import { CloudDownload, Square } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFormat } from "@/i18n/use-format";
import type { PcaProgress, PcaResultSummary } from "@/lib/integrations/pennylane/cutoff-pca/extraction";
import type { Row } from "../core/types";
import { localizeMessage, localizeReason } from "./localize";

const WINDOW_VALUES = ["12", "24", "36", "60", "0"] as const;

type BatchResponse = {
  id?: string;
  complete?: boolean;
  error?: string;
  progress?: PcaProgress;
  summary?: PcaResultSummary | null;
  warnings?: string[];
  rows?: number;
};

/**
 * Extraction PCA depuis les factures clients Pennylane (vue de contrôle) :
 * lots successifs avec barre de progression, reprise après erreur.
 */
export function PcaPanel({
  month,
  hasRows,
  disabled,
  onExtracted,
}: {
  month: string;
  hasRows: boolean;
  disabled: boolean;
  onExtracted: (rows: Row[]) => void;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const windows = WINDOW_VALUES.map((value) => ({ value, label: t(`pca.windows.${value}`) }));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<PcaProgress | null>(null);
  const [summary, setSummary] = useState<PcaResultSummary | null>(null);
  const [error, setError] = useState("");
  const [issuedWindow, setIssuedWindow] = useState("36");
  const [resumable, setResumable] = useState(false);
  const jobId = useRef<string | undefined>(undefined);
  const stop = useRef(false);

  async function extract() {
    setRunning(true);
    setError("");
    stop.current = false;
    try {
      while (!stop.current) {
        const response = await fetch("/api/cutoff/pca", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ month, id: jobId.current, issuedMonths: Number(issuedWindow) }),
        });
        const body = (await response.json()) as BatchResponse;
        if (body.id) jobId.current = body.id;
        if (body.progress) setProgress(body.progress);
        if (!response.ok) {
          setResumable(Boolean(body.id));
          throw new Error(body.error ?? "Extraction PCA impossible.");
        }
        if (body.complete && body.id) {
          const rows: Row[] = [];
          let offset: number | null = 0;
          while (offset !== null) {
            const page: Response = await fetch(
              `/api/cutoff/pca?id=${encodeURIComponent(body.id)}&offset=${offset}`,
            );
            const part: { rows: Row[]; next: number | null; error?: string } = await page.json();
            if (!page.ok) throw new Error(part.error);
            rows.push(...part.rows);
            offset = part.next;
          }
          setSummary(body.summary ?? null);
          setResumable(false);
          jobId.current = undefined;
          onExtracted(rows);
          toast.success(t("pca.toast", { count: rows.length }));
          return;
        }
        setResumable(true);
      }
    } catch (e) {
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setRunning(false);
    }
  }

  const percent =
    progress && progress.phase !== "listing" && progress.total > 0
      ? Math.round((progress.processed / progress.total) * 100)
      : null;

  const phaseLabel = progress
    ? progress.phase === "listing"
      ? t("pca.phase.listing", { count: progress.total })
      : progress.phase === "customers"
        ? t("pca.phase.customers")
        : t("pca.phase.details", {
            processed: f.number(progress.processed, 0),
            total: f.number(progress.total, 0),
          })
    : "";

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("pca.title")}</CardTitle>
        <CardDescription>{t("pca.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <span className="eyebrow text-muted-foreground" id="pca-window-label">
              {t("pca.windowLabel")}
            </span>
            <Select
              items={windows}
              value={issuedWindow}
              onValueChange={(v) => v && setIssuedWindow(v)}
              disabled={running || resumable}
            >
              <SelectTrigger className="w-48" aria-labelledby="pca-window-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {windows.map((w) => (
                  <SelectItem key={w.value} value={w.value}>
                    {w.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="secondary"
            disabled={disabled || running || (hasRows && !resumable)}
            onClick={extract}
          >
            <CloudDownload strokeWidth={1.8} />
            {running ? t("pca.extracting") : resumable ? t("pca.resume") : t("pca.extract")}
          </Button>
          {running && (
            <Button
              variant="outline"
              onClick={() => {
                stop.current = true;
              }}
            >
              <Square strokeWidth={1.8} />
              {t("pca.stop")}
            </Button>
          )}
          {hasRows && !resumable && !running && (
            <span className="text-sm text-muted-foreground">{t("pca.clearFirst")}</span>
          )}
        </div>
        {(running || progress) && progress && !summary && (
          <Progress value={percent} aria-label={t("pca.progressAria")}>
            <ProgressLabel>{phaseLabel}</ProgressLabel>
            <ProgressValue>
              {() =>
                percent === null
                  ? t("pca.progressCalls", { requests: progress.requests })
                  : t("pca.progressFull", {
                      percent,
                      total: progress.totalRequests,
                      cached: progress.cacheHits,
                    })
              }
            </ProgressValue>
          </Progress>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {summary && (
          <PcaSummary
            summary={summary}
            requests={progress?.totalRequests ?? 0}
            cacheHits={progress?.cacheHits ?? 0}
          />
        )}
      </CardContent>
    </Card>
  );
}

function PcaSummary({
  summary,
  requests,
  cacheHits,
}: {
  summary: PcaResultSummary;
  requests: number;
  cacheHits: number;
}) {
  const t = useTranslations("cutoff");
  const c = summary.counts;
  return (
    <div className="space-y-3 border-t border-border pt-3 text-sm">
      <SectionTitle>{t("pca.resultTitle")}</SectionTitle>
      <div className="flex flex-wrap gap-2">
        <Badge variant="info">{t("pca.invoicesRead", { count: summary.invoices })}</Badge>
        <Badge variant="info">{t("pca.linesCount", { count: c.lines })}</Badge>
        <Badge variant="success">{t("pca.retained", { count: c.eligible })}</Badge>
        <Badge variant="secondary">{t("pca.monthlyExcluded", { count: c.monthly_excluded })}</Badge>
        <Badge variant="secondary">{t("pca.expired", { count: c.expired_excluded })}</Badge>
        <Badge variant={c.quarantine ? "warning" : "secondary"}>
          {t("pca.quarantine", { count: c.quarantine })}
        </Badge>
        <Badge variant="secondary">{t("pca.requests", { requests, cached: cacheHits })}</Badge>
      </div>
      {summary.diagnostic.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            {t("pca.quarantineSummary", { count: summary.quarantineTotal })}
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {summary.diagnostic.map((d) => (
              <li key={d.Motif}>
                {t("pca.reasonCount", {
                  reason: localizeReason(t, d.Motif),
                  count: d["Nombre de lignes"],
                })}
              </li>
            ))}
          </ul>
          <div className="mt-3 max-h-64 overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="p-1">{t("pca.invoice")}</th>
                  <th className="p-1">{t("pca.label")}</th>
                  <th className="p-1 text-right">{t("pca.amount")}</th>
                  <th className="p-1">{t("pca.reason")}</th>
                </tr>
              </thead>
              <tbody>
                {summary.quarantine.map((q) => (
                  <tr key={`${q.Source}-${q["N° facture"]}-${q.Libellé}`} className="border-t border-border">
                    <td className="p-1">{q["N° facture"]}</td>
                    <td className="max-w-80 truncate p-1" title={q.Libellé}>
                      {q.Libellé}
                    </td>
                    <td className="figure p-1 text-right">{q["Montant HT"] || "—"}</td>
                    <td className="p-1">{localizeReason(t, q.Motif ?? "")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
