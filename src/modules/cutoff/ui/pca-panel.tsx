"use client";
import { CloudDownload, Square } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { plural } from "@/lib/core/format";
import type { PcaProgress, PcaResultSummary } from "@/lib/integrations/pennylane/cutoff-pca/extraction";
import type { Row } from "../core/types";

const WINDOWS = [
  { value: "12", label: "12 mois" },
  { value: "24", label: "24 mois" },
  { value: "36", label: "36 mois (défaut)" },
  { value: "60", label: "60 mois" },
  { value: "0", label: "Sans limite" },
];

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
          toast.success(
            `${plural(rows.length, "ligne")} PCA extraite${rows.length > 1 ? "s" : ""} de Pennylane.`,
          );
          return;
        }
        setResumable(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  const percent =
    progress && progress.phase !== "listing" && progress.total > 0
      ? Math.round((progress.processed / progress.total) * 100)
      : null;

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Contrôle PCA depuis Pennylane</CardTitle>
        <CardDescription>
          Les PCA sont recalculés automatiquement dans Power BI : cette extraction sert de contrôle.
          L’objectif est de générer l’écriture PCA du mois de clôture dans Pennylane (section « Écriture
          Pennylane »).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <span className="eyebrow text-muted-foreground" id="pca-window-label">
              Factures émises sur
            </span>
            <Select
              items={WINDOWS}
              value={issuedWindow}
              onValueChange={(v) => v && setIssuedWindow(v)}
              disabled={running || resumable}
            >
              <SelectTrigger className="w-48" aria-labelledby="pca-window-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {WINDOWS.map((w) => (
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
            {running
              ? "Extraction en cours…"
              : resumable
                ? "Reprendre l’extraction"
                : "Extraire les factures clients"}
          </Button>
          {running && (
            <Button
              variant="outline"
              onClick={() => {
                stop.current = true;
              }}
            >
              <Square strokeWidth={1.8} />
              Arrêter après ce lot
            </Button>
          )}
          {hasRows && !resumable && !running && (
            <span className="text-sm text-muted-foreground">
              Videz la grille pour relancer une extraction.
            </span>
          )}
        </div>
        {(running || progress) && progress && !summary && (
          <Progress value={percent} aria-label="Avancement de l’extraction PCA">
            <ProgressLabel>{progress.label}</ProgressLabel>
            <ProgressValue>
              {() =>
                percent === null
                  ? `${progress.requests} appels`
                  : `${percent} % · ${progress.totalRequests} appels · ${progress.cacheHits} en cache`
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
  const c = summary.counts;
  return (
    <div className="space-y-3 border-t border-border pt-3 text-sm">
      <SectionTitle>Résultat de l’extraction</SectionTitle>
      <div className="flex flex-wrap gap-2">
        <Badge variant="info">
          {plural(summary.invoices, "facture")} lue{summary.invoices > 1 ? "s" : ""}
        </Badge>
        <Badge variant="info">{plural(c.lines, "ligne")}</Badge>
        <Badge variant="success">
          {c.eligible} retenue{c.eligible > 1 ? "s" : ""} au PCA
        </Badge>
        <Badge variant="secondary">
          {c.monthly_excluded} mensuelle{c.monthly_excluded > 1 ? "s" : ""} exclue
          {c.monthly_excluded > 1 ? "s" : ""}
        </Badge>
        <Badge variant="secondary">
          {c.expired_excluded} période{c.expired_excluded > 1 ? "s" : ""} terminée
          {c.expired_excluded > 1 ? "s" : ""}
        </Badge>
        <Badge variant={c.quarantine ? "warning" : "secondary"}>{c.quarantine} en quarantaine</Badge>
        <Badge variant="secondary">
          {requests} appels Pennylane · {cacheHits} facture{cacheHits > 1 ? "s" : ""} en cache
        </Badge>
      </div>
      {summary.diagnostic.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">
            Lignes en quarantaine : {summary.quarantineTotal}. Aucune n’entre dans le PCA tant que sa période
            n’est pas lisible.
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {summary.diagnostic.map((d) => (
              <li key={d.Motif}>
                {d.Motif} : <span className="figure">{d["Nombre de lignes"]}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 max-h-64 overflow-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="p-1">Facture</th>
                  <th className="p-1">Libellé</th>
                  <th className="p-1 text-right">HT</th>
                  <th className="p-1">Motif</th>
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
                    <td className="p-1">{q.Motif}</td>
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
