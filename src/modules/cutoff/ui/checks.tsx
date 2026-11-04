"use client";
import { CircleAlert, CircleCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { useFormat } from "@/i18n/use-format";
import type { ActionCode } from "../core/types";
import { problemMessage } from "./localize";
import type { EngineRun } from "./run-engine";

export type CheckedRun = { type: ActionCode; lines: number; run: EngineRun };

/**
 * Contrôles résumés sur une ligne : l'essentiel (bloquants, avertissements, équilibre) reste
 * visible, le détail des contrôles s'ouvre à la demande.
 */
export function ChecksBar({ runs }: { runs: CheckedRun[] }) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const active = runs.filter((r) => r.lines > 0);
  const problems = active.flatMap((r) => r.run.validation.problems.map((p) => ({ ...p, type: r.type })));
  const blocking = problems.filter((p) => p.severity === "bloquant").length;
  const warnings = problems.filter((p) => p.severity === "avertissement").length;
  const unbalanced = active.filter((r) => !r.run.balance.balanced);
  const incoherent = active.filter((r) => r.run.totals.coherent === false);
  const ok = blocking === 0 && unbalanced.length === 0 && incoherent.length === 0;
  const multiple = runs.length > 1;

  return (
    <details className="group border-t border-border">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-5 py-3 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50">
        {ok ? (
          <CircleCheck className="size-4 text-success" strokeWidth={1.8} />
        ) : (
          <CircleAlert className="size-4 text-destructive" strokeWidth={1.8} />
        )}
        <span className="font-semibold text-ink">{t("checks.title")}</span>
        <Badge variant={blocking ? "danger" : "success"}>
          {t("closing.checks.blocking", { count: blocking })}
        </Badge>
        <Badge variant={warnings ? "warning" : "secondary"}>
          {t("closing.checks.warnings", { count: warnings })}
        </Badge>
        {active.map((r) => (
          <Badge key={r.type} variant={r.run.balance.balanced ? "success" : "danger"}>
            {multiple ? `${r.type} · ` : ""}
            {r.run.balance.balanced ? t("checks.balanced") : t("checks.unbalanced")}
          </Badge>
        ))}
        <span className="ml-auto text-xs text-muted-foreground group-open:hidden">
          {t("closing.checks.show")}
        </span>
      </summary>
      <div className="space-y-2 px-5 pb-4">
        {active.map((r) => (
          <p key={r.type} className="figure text-xs text-muted-foreground">
            {multiple ? `${r.type} · ` : ""}
            {t("checks.balance", {
              debit: f.money(r.run.balance.totalDebit),
              credit: f.money(r.run.balance.totalCredit),
              difference: f.money(r.run.balance.difference),
            })}
          </p>
        ))}
        {active
          .filter((r) => r.run.totals.coherenceMessage && (r.type === "PCA" || r.type === "AAE"))
          .map((r) => (
            <p
              key={r.type}
              className={`text-sm ${r.run.totals.coherent ? "text-success" : "text-destructive"}`}
            >
              {t(`coherence.${r.type as "PCA" | "AAE"}.${r.run.totals.coherent ? "ok" : "ko"}`)}
            </p>
          ))}
        {problems.length === 0 && <p className="text-sm text-muted-foreground">{t("checks.none")}</p>}
        <div className="max-h-56 overflow-y-auto">
          {problems.map((p) => (
            <p
              key={`${p.type}-${p.line}-${p.code}-${p.message}`}
              className={`mt-1 flex items-start gap-2 text-sm ${p.severity === "bloquant" ? "text-destructive" : "text-muted-foreground"}`}
            >
              <Badge
                variant={
                  p.severity === "bloquant" ? "danger" : p.severity === "avertissement" ? "warning" : "info"
                }
              >
                {t(`checks.severity.${p.severity}`)}
              </Badge>
              <span>
                {multiple ? `${p.type} · ` : ""}
                {t(p.line > 0 ? "checks.problemLine" : "checks.problemGlobal", {
                  line: p.line,
                  code: p.code,
                  message: problemMessage(t, p),
                })}
              </span>
            </p>
          ))}
        </div>
      </div>
    </details>
  );
}

/** Aperçu de l'écriture comptable produite par un type. */
export function JournalPreview({ type, run }: { type: ActionCode; run: EngineRun }) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const { lines } = run.journal;
  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold text-ink">
        {type} · {t("preview.summary", { count: lines.length })}
      </p>
      {lines.length > 0 && (
        <div
          data-scroll=""
          className="max-h-80 overflow-y-auto overflow-x-clip rounded-lg border border-border"
        >
          <table className="data-table table-fixed">
            <thead>
              <tr>
                <th className="w-24">{t("preview.date")}</th>
                <th className="w-20">{t("preview.account")}</th>
                <th>{t("preview.label")}</th>
                <th className="w-28 text-right">{t("preview.debit")}</th>
                <th className="w-28 text-right">{t("preview.credit")}</th>
                <th className="hidden w-36 xl:table-cell">{t("preview.analytic")}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: lignes d'aperçu en lecture seule, sans identifiant propre.
                <tr key={i}>
                  <td className="figure text-xs">{f.date(l.date)}</td>
                  <td className="figure text-xs">{l.account}</td>
                  <td className="truncate" title={l.lineLabel}>
                    {l.lineLabel}
                  </td>
                  <td className="figure text-right">{l.debit ? f.money(l.debit) : "—"}</td>
                  <td className="figure text-right">{l.credit ? f.money(l.credit) : "—"}</td>
                  <td className="hidden truncate text-muted-foreground xl:table-cell">{l.category ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
