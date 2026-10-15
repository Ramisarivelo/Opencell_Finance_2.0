"use client";
import { useEffect, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { BillingSource } from "@/lib/contracts/billing-source";
import { frMoney } from "@/lib/core/format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { billingState, billingVersion, saveCompletion } from "./actions";
import { generateForecast } from "./engine/forecast/generate";
import { readMrrFile } from "./engine/reader/read-mrr";
import { buildInvoiceReference } from "./engine/reference/invoice-reference";
import { MANUAL_FIELDS, MANUAL_LABELS, type ManualValues } from "./engine/reference/manual";
import { type CompletionCandidate, completionCandidates } from "./engine/views";
import { buildForecastWorkbook } from "./export/forecast-workbook";

export function BillingWorkspace() {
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
      computationError = String(e);
    }
  return (
    <div className="space-y-6">
      <PageHeader
        title="Base de facturation"
        description="MRR validé ou classeur importé, rapproché des factures Fact_Revenue."
        actions={
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run(async () => setState(await billingState()))}
          >
            Actualiser les références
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
          Version MRR validée
          <select
            aria-label="Version validée"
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
              Sélectionner
            </option>
            {state?.versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="billing-file" className="space-y-2 text-sm">
          Ou importer MRR.xlsx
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
          Mois de clôture
          <Input
            id="billing-closing"
            type="month"
            value={closing}
            onChange={(e) => setClosing(e.target.value)}
          />
        </label>
        <p className="text-sm text-muted-foreground md:col-span-3">
          {source?.metadata.sourceName ?? "Aucune source sélectionnée"} ·{" "}
          {state?.facts.snapshot
            ? `${state.facts.snapshot.rowCount} lignes Fact_Revenue`
            : "Actualisez Fact_Revenue depuis Sources de données."}
        </p>
      </div>
      {result && (
        <>
          <div className="grid gap-4 md:grid-cols-3">
            <KpiCard label="Lignes générées" value={String(result.metadata.generatedRows)} />
            <KpiCard
              label="Anomalies bloquantes"
              value={String(result.errors.length)}
              tone={result.errors.length ? "negative" : "positive"}
            />
            <KpiCard
              label="Compléments à saisir"
              value={String(candidates.filter((c) => c.needs.length).length)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex gap-2 text-sm">
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
              Exiger des lignes complètes avant export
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
              Exporter Revenue.xlsx
            </Button>
          </div>
          <div className="glass overflow-auto p-4">
            <h2 className="mb-3 font-semibold">Scénarios</h2>
            <table className="w-full text-sm">
              <tbody>
                {Object.entries(result.metadata.scenarios).map(([code, s]) => (
                  <tr key={code} className="border-b">
                    <td className="p-3">{code}</td>
                    <td>{s.generatedRows} lignes</td>
                    <td className="figure">{frMoney(s.totalExVat)} HT</td>
                    <td>{s.complete ? "Complet" : "À compléter"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="glass p-4">
            <h2 className="mb-3 font-semibold">Points à compléter — réutilisés automatiquement</h2>
            {candidates.map((c) => (
              <div key={c.key} className="flex flex-wrap items-center justify-between gap-3 border-b py-3">
                <div>
                  <p>
                    {c.customer} · {c.projectCode ?? "Sans code"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {c.needs.map((n) => MANUAL_LABELS[n]).join(", ") || "Complément disponible"}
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
                  Compléter
                </Button>
              </div>
            ))}
          </div>
          <details className="glass p-4">
            <summary>Contrôles et décisions ({result.errors.length + result.warnings.length})</summary>
            {[...result.errors, ...result.warnings].map((e) => (
              <p key={`${e.code}-${e.message}-${e.sheet}-${e.row}`} className="mt-2 text-sm">
                {e.code} — {e.message}
              </p>
            ))}
            {result.decisions.map((d) => (
              <div key={d.decisionId} className="mt-3 border-t pt-2 text-sm">
                <p className="font-medium">
                  {d.scenario} · {d.endCustomer} · {d.projectCode} · {d.period}
                </p>
                <p>
                  {
                    {
                      READY: "Prêt",
                      INCOMPLETE: "À compléter",
                      BLOCKED: "Bloqué",
                      NOT_DUE: "Non échu",
                      NO_AMOUNT: "Sans montant",
                    }[d.status]
                  }
                </p>
                {d.issues.map((issue) => (
                  <p key={`${issue.code}-${issue.message}`} className="text-muted-foreground">
                    {issue.message}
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
            <DialogTitle>Complément de facturation</DialogTitle>
            <DialogDescription>
              {candidate?.customer} · {candidate?.projectCode}. Les données des factures réelles restent
              prioritaires.
            </DialogDescription>
          </DialogHeader>
          {MANUAL_FIELDS.map((key) => (
            <label htmlFor={`completion-${key}`} key={key} className="text-sm">
              {MANUAL_LABELS[key]}
              {key === "billingMode" ? (
                <select
                  id={`completion-${key}`}
                  className="h-9 w-full rounded border bg-background"
                  value={values[key] ?? ""}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                >
                  <option value="">Non renseigné</option>
                  {["Monthly", "Quarterly", "Semi-annual", "Annual"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              ) : (
                <Input
                  id={`completion-${key}`}
                  type={key === "anchorDate" ? "date" : "text"}
                  value={values[key] ?? ""}
                  placeholder={key === "vatRate" ? "0.2 pour 20 %" : undefined}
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
            Enregistrer dans Neon
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
