"use client";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import type { BillingSource } from "@/lib/contracts/billing-source";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { billingState, billingVersion, saveCompletion } from "./actions";
import { generateForecast } from "./engine/forecast/generate";
import { readMrrFile } from "./engine/reader/read-mrr";
import { buildInvoiceReference } from "./engine/reference/invoice-reference";
import { MANUAL_FIELDS, type ManualField, type ManualValues } from "./engine/reference/manual";
import { type CompletionCandidate, completionCandidates } from "./engine/views";
import { buildForecastWorkbook } from "./export/forecast-workbook";
import { issueText } from "./issue-text";

export function BillingWorkspace() {
  const t = useTranslations("billing");
  const f = useFormat();
  const text = (issue: Parameters<typeof issueText>[2]) => issueText(t, f, issue);
  const fieldLabel = (key: ManualField) => t(`fields.${key}`);
  const [state, setState] = useState<Awaited<ReturnType<typeof billingState>> | null>(null);
  const [source, setSource] = useState<BillingSource | null>(null);
  const [closing, setClosing] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [candidate, setCandidate] = useState<CompletionCandidate | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [strict, setStrict] = useState(true);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    billingState()
      .then(setState)
      .catch((e) => setError(e.message));
  }, []);
  const reference = state ? buildInvoiceReference(state.facts.lines, state.facts.snapshot) : null;
  let result: ReturnType<typeof generateForecast> | null = null;
  let candidates: CompletionCandidate[] = [];
  let computationError = "";
  const sourceIssues = source ? [...source.errors, ...source.warnings] : [];
  if (source && reference && state)
    try {
      result = generateForecast(source, {
        reference,
        manual: state.manual,
        closing,
        allowIncomplete: !strict,
      });
      candidates = completionCandidates(
        source,
        reference,
        state.manual,
        closing || source.metadata.closingMonth,
      );
    } catch (e) {
      computationError = t("errors.computation", { detail: String(e) });
    }
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("header.title")}
        description={t("header.description")}
        actions={
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run(async () => setState(await billingState()))}
          >
            {t("header.refresh")}
          </Button>
        }
      />
      {(error || computationError) && (
        <div role="alert" className="glass p-4 text-destructive">
          {error || computationError}
        </div>
      )}
      <div className="glass grid gap-4 p-5 md:grid-cols-3">
        <label className="space-y-2 text-sm">
          {t("source.versionLabel")}
          <select
            aria-label={t("source.versionAria")}
            className="h-9 w-full rounded border bg-background px-2"
            disabled={busy}
            defaultValue=""
            onChange={(e) =>
              run(async () => {
                const next = await billingVersion(e.target.value);
                setSource(next);
                setClosing(next.metadata.closingMonth ?? "");
              })
            }
          >
            <option value="" disabled>
              {t("source.select")}
            </option>
            {state?.versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="billing-file" className="space-y-2 text-sm">
          {t("source.importLabel")}
          <Input
            disabled={busy}
            id="billing-file"
            type="file"
            accept=".xlsx,.xlsm"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file)
                run(async () => {
                  const read = await readMrrFile(await file.arrayBuffer(), file.name);
                  setSource(read.source);
                  setClosing(read.source.metadata.closingMonth ?? "");
                });
            }}
          />
        </label>
        <label htmlFor="billing-closing" className="space-y-2 text-sm">
          {t("source.closingLabel")}
          <Input
            id="billing-closing"
            type="month"
            value={closing}
            onChange={(e) => setClosing(e.target.value)}
          />
        </label>
        <p className="text-sm text-muted-foreground md:col-span-3">
          {source?.metadata.sourceName ?? t("source.none")} ·{" "}
          {state?.facts.snapshot
            ? t("source.facts", { count: state.facts.snapshot.rowCount })
            : t("source.factsMissing")}
        </p>
      </div>
      {result && (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <KpiCard label={t("kpi.rows")} value={f.number(result.metadata.generatedRows, 0)} />
            <KpiCard
              label={t("kpi.blocking")}
              value={f.number(result.errors.length, 0)}
              tone={result.errors.length ? "negative" : "positive"}
            />
            <KpiCard
              label={t("kpi.toComplete")}
              value={f.number(candidates.filter((c) => c.needs.length).length, 0)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex gap-2 text-sm">
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
              {t("export.strict")}
            </label>
            <Button
              disabled={
                busy || result.errors.some((e) => e.blocking) || (strict && !result.metadata.complete)
              }
              onClick={() =>
                run(async () => {
                  if (result)
                    await downloadWorkbook(
                      await buildForecastWorkbook(result.forecasts),
                      `Revenue-${closing}.xlsx`,
                    );
                })
              }
            >
              {t("export.button")}
            </Button>
          </div>
          <div className="glass overflow-auto p-4">
            <h2 className="mb-3 font-semibold">{t("scenarios.title")}</h2>
            <table className="w-full text-sm">
              <tbody>
                {Object.entries(result.metadata.scenarios).map(([code, s]) => (
                  <tr key={code} className="border-b">
                    <td className="p-3">{code}</td>
                    <td>{t("scenarios.rows", { count: s.generatedRows })}</td>
                    <td className="figure">{t("scenarios.exVat", { amount: f.money(s.totalExVat) })}</td>
                    <td>{s.complete ? t("scenarios.complete") : t("scenarios.incomplete")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="glass p-4">
            <h2 className="mb-3 font-semibold">{t("completion.title")}</h2>
            {candidates.map((c) => (
              <div key={c.key} className="flex flex-wrap items-center justify-between gap-3 border-b py-3">
                <div>
                  <p>
                    {c.customer} · {c.projectCode ?? t("completion.noCode")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {c.needs.map((n) => fieldLabel(n)).join(", ") || t("completion.available")}
                  </p>
                </div>
                <Button
                  variant="outline"
                  onClick={() => {
                    setCandidate(c);
                    setValues(
                      Object.fromEntries(Object.entries(c.manual ?? {}).map(([k, v]) => [k, String(v)])),
                    );
                  }}
                >
                  {t("completion.action")}
                </Button>
              </div>
            ))}
          </div>
          <details className="glass p-4">
            <summary>
              {t("checks.summary", {
                count: result.errors.length + result.warnings.length + sourceIssues.length,
              })}
            </summary>
            {sourceIssues.length > 0 && <p className="mt-2 text-sm font-medium">{t("checks.sourceTitle")}</p>}
            {sourceIssues.map((e) => (
              <p key={`${e.code}-${e.message}-${e.sheet}-${e.row}-${e.cell}`} className="mt-2 text-sm">
                {e.code} — {text(e)}
                {e.sheet || e.cell || e.row
                  ? ` (${[e.sheet, e.cell ?? (e.row ? t("checks.row", { row: e.row }) : null)].filter(Boolean).join(" · ")})`
                  : ""}
              </p>
            ))}
            {[...result.errors, ...result.warnings].map((e) => (
              <p key={`${e.code}-${e.message}-${e.sheet}-${e.row}`} className="mt-2 text-sm">
                {e.code} — {text(e)}
              </p>
            ))}
            {result.decisions.map((d) => (
              <div key={d.decisionId} className="mt-3 border-t pt-2 text-sm">
                <p className="font-medium">
                  {d.scenario} · {d.endCustomer} · {d.projectCode} · {d.period}
                </p>
                <p>{t(`status.${d.status}`)}</p>
                {d.issues.map((issue) => (
                  <p key={`${issue.code}-${issue.message}`} className="text-muted-foreground">
                    {text(issue)}
                  </p>
                ))}
              </div>
            ))}
          </details>
        </>
      )}
      <Dialog
        open={!!candidate}
        onOpenChange={(open) => {
          if (!open) setCandidate(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>{t("dialog.title")}</DialogTitle>
            <DialogDescription>
              {t("dialog.description", {
                customer: candidate?.customer ?? "",
                project: candidate?.projectCode ?? t("completion.noCode"),
              })}
            </DialogDescription>
          </DialogHeader>
          {MANUAL_FIELDS.map((key) => (
            <label htmlFor={`completion-${key}`} key={key} className="text-sm">
              {fieldLabel(key)}
              {key === "billingMode" ? (
                <select
                  id={`completion-${key}`}
                  className="h-9 w-full rounded border bg-background"
                  value={values[key] ?? ""}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                >
                  <option value="">{t("dialog.notSet")}</option>
                  {["Monthly", "Quarterly", "Semi-annual", "Annual"].map((v) => (
                    <option key={v} value={v}>
                      {t(`modes.${v as "Monthly"}`)}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id={`completion-${key}`}
                  type={key === "anchorDate" ? "date" : "text"}
                  value={values[key] ?? ""}
                  placeholder={key === "vatRate" ? t("dialog.vatPlaceholder") : undefined}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                />
              )}
            </label>
          ))}
          <Button
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (!candidate) return;
                const parsed = Object.fromEntries(
                  Object.entries(values)
                    .filter(([, v]) => v.trim())
                    .map(([k, v]) => [k, k === "paymentDelayDays" ? Number(v) : v.trim()]),
                );
                setState(
                  await saveCompletion(
                    candidate.projectCode,
                    candidate.customer,
                    parsed as ManualValues,
                    state?.manual[candidate.key]?.updatedAt ?? null,
                  ),
                );
                setCandidate(null);
              })
            }
          >
            {t("dialog.save")}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
