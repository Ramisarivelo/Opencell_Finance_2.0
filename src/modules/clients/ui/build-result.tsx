"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useFormat } from "@/i18n/use-format";
import type { ImportProblem } from "../core/dimension";
import type { Anomaly, ApplyStats, BuildPreview, BuildSources } from "../core/types";
import { formatTimestamp } from "./shared";

const MAX_EXAMPLES = 12;
const MAX_PROBLEMS = 10;

/** Points à vérifier relevés à la lecture d'un classeur (ligne du classeur + message). */
export function ProblemsList({ problems }: { problems: ImportProblem[] }) {
  const t = useTranslations("clients");
  if (problems.length === 0) return null;
  return (
    <div className="space-y-1 rounded-md border border-border/60 p-3">
      <Badge variant="warning">{t("excel.problems", { count: problems.length })}</Badge>
      <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
        {problems.slice(0, MAX_PROBLEMS).map((problem) => (
          <li key={`${problem.row}-${problem.message}`}>
            {t("excel.problemRow", { row: problem.row, message: problem.message })}
          </li>
        ))}
        {problems.length > MAX_PROBLEMS && (
          <li>{t("excel.moreProblems", { count: problems.length - MAX_PROBLEMS })}</li>
        )}
      </ul>
    </div>
  );
}

/** Ce qui est créé ou complété par une construction ou un import (ou qui le serait, en aperçu). */
export function StatsView({ stats }: { stats: ApplyStats }) {
  const t = useTranslations("clients");
  const f = useFormat();
  const rows = [
    { key: "end", created: stats.endCreated, updated: stats.endUpdated },
    { key: "billable", created: stats.billableCreated, updated: stats.billableUpdated },
    { key: "lines", created: stats.linesCreated, updated: stats.linesUpdated },
  ] as const;
  return (
    <div className="space-y-2">
      <table className="w-full max-w-lg text-sm">
        <caption className="sr-only">{t("build.stats.caption")}</caption>
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th scope="col" className="py-1 pr-3 font-medium">
              <span className="sr-only">{t("build.stats.what")}</span>
            </th>
            <th scope="col" className="px-3 py-1 text-right font-medium">
              {t("build.stats.created")}
            </th>
            <th scope="col" className="py-1 pl-3 text-right font-medium">
              {t("build.stats.updated")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b border-border/50 last:border-0">
              <th scope="row" className="py-1 pr-3 text-left font-normal text-ink">
                {t(`build.stats.${row.key}`)}
              </th>
              <td className="figure px-3 py-1 text-right">{f.number(row.created, 0)}</td>
              <td className="figure py-1 pl-3 text-right">{f.number(row.updated, 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-sm text-ink">
        {t("build.stats.aliases", { count: f.number(stats.aliasesAdded, 0) })}
      </p>
      {stats.conflicts.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-ink-2 hover:underline">
            {t("build.stats.conflicts", { count: stats.conflicts.length })}
          </summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
            {stats.conflicts.slice(0, MAX_EXAMPLES).map((conflict, index) => (
              <li key={`${index}-${conflict}`}>{conflict}</li>
            ))}
            {stats.conflicts.length > MAX_EXAMPLES && (
              <li className="list-none">
                {t("build.anomalies.more", { count: stats.conflicts.length - MAX_EXAMPLES })}
              </li>
            )}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Volumes lus dans chaque source : permet de vérifier que la construction a bien vu les données attendues. */
function ReadView({ read, requested }: { read: BuildPreview["read"]; requested: Requested }) {
  const t = useTranslations("clients");
  const items: { key: string; asked: boolean; text: string | null }[] = [
    {
      key: "facts",
      asked: requested.facts,
      text: read.facts
        ? t("build.read.facts", {
            lines: read.facts.lines,
            date: read.facts.fetchedAt ? formatTimestamp(read.facts.fetchedAt) : "—",
          })
        : null,
    },
    {
      key: "mrr",
      asked: requested.mrr,
      text: read.mrr ? t("build.read.mrr", { lines: read.mrr.lines }) : null,
    },
    {
      key: "billing",
      asked: requested.billing,
      text: read.billing ? t("build.read.billing", { rows: read.billing.rows }) : null,
    },
    {
      key: "legacy",
      asked: requested.legacy,
      text: read.legacy
        ? t("build.read.legacy", { customers: read.legacy.customers, edited: read.legacy.edited })
        : null,
    },
    {
      key: "dimension",
      asked: requested.dimension,
      text: read.dimension
        ? t("build.read.dimension", {
            ends: read.dimension.endCustomers,
            projects: read.dimension.projects,
            billables: read.dimension.billables,
          })
        : null,
    },
  ];
  const shown = items.filter((item) => item.asked || item.text !== null);
  if (shown.length === 0) return null;
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium text-ink">{t("build.read.title")}</h4>
      <ul className="space-y-0.5 text-sm">
        {shown.map((item) => (
          <li key={item.key} className="flex flex-wrap gap-x-2">
            <span className="text-muted-foreground">{t(`build.read.label_${item.key}`)}</span>
            {item.text !== null ? (
              <span className="text-ink">{item.text}</span>
            ) : (
              <span className="text-warning">{t("build.read.unavailable")}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Anomalies de la construction : un libellé explicatif par code, le nombre et quelques exemples dépliables. */
function AnomaliesView({ anomalies }: { anomalies: Anomaly[] }) {
  const t = useTranslations("clients");
  const f = useFormat();
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium text-ink">{t("build.anomalies.title")}</h4>
      {anomalies.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("build.anomalies.none")}</p>
      ) : (
        <ul className="space-y-2">
          {anomalies.map((anomaly) => {
            const known = t.has(`anomalies.${anomaly.code}.title`);
            const examples = anomaly.examples.slice(0, MAX_EXAMPLES);
            return (
              <li key={anomaly.code} className="rounded-md border border-border/60 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="warning" className="figure">
                    {f.number(anomaly.count, 0)}
                  </Badge>
                  <span className="text-sm font-medium text-ink">
                    {known ? t(`anomalies.${anomaly.code}.title`) : anomaly.code}
                  </span>
                </div>
                {known && (
                  <p className="mt-1 text-xs text-muted-foreground">{t(`anomalies.${anomaly.code}.help`)}</p>
                )}
                {examples.length > 0 && (
                  <details className="mt-1 text-xs">
                    <summary className="cursor-pointer text-ink-2 hover:underline">
                      {t("build.anomalies.examples", { count: examples.length })}
                    </summary>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
                      {examples.map((example, index) => (
                        <li key={`${index}-${example}`}>{example}</li>
                      ))}
                      {anomaly.count > examples.length && (
                        <li className="list-none">
                          {t("build.anomalies.more", { count: anomaly.count - examples.length })}
                        </li>
                      )}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Sources demandées pour une exécution (le classeur est une source à part). */
export type Requested = BuildSources & { dimension: boolean };

/** Résultat d'un aperçu ou d'une construction : volumes lus, compteurs et anomalies. */
export function BuildResult({
  built,
  preview,
  requested,
}: {
  built: boolean;
  preview: BuildPreview;
  requested: Requested;
}) {
  const t = useTranslations("clients");
  return (
    <output className="block space-y-4 rounded-md border border-border/60 bg-muted/30 p-4">
      <div>
        <h3 className="font-heading text-sm font-semibold text-ink">
          {built ? t("build.resultBuilt") : t("build.resultPreview")}
        </h3>
        <p className="text-xs text-muted-foreground">
          {built ? t("build.resultBuiltHelp") : t("build.resultPreviewHelp")}
        </p>
      </div>
      <ReadView read={preview.read} requested={requested} />
      <StatsView stats={preview.stats} />
      <AnomaliesView anomalies={preview.anomalies} />
    </output>
  );
}
