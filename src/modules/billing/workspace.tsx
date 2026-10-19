"use client";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import type { BillingSource } from "@/lib/contracts/billing-source";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { billingState, billingVersion, saveCompletion } from "./actions";
import { readMrrFile } from "./engine/reader/read-mrr";
import { buildInvoiceReference } from "./engine/reference/invoice-reference";
import { MANUAL_FIELDS, type ManualField, type ManualValues } from "./engine/reference/manual";
import { orderedScenarios } from "./engine/scenarios";
import { type CompletionCandidate, completionCandidates } from "./engine/views";
import { buildForecastWorkbook } from "./export/forecast-workbook";
import { toRevenueLine } from "./publish/lines";
import { type Edits, effectiveForecasts, pruneEdits, rowId } from "./ui/explorer-logic";
import { generateBilling } from "./ui/generate";
import type { LoadPhase } from "./ui/load-animation";
import { StepCheck } from "./ui/step-check";
import { StepGenerate } from "./ui/step-generate";
import { StepSettings } from "./ui/step-settings";
import { type SourceMode, StepSource, type VersionInfo } from "./ui/step-source";
import { Stepper } from "./ui/stepper";
import {
  type BillingSettings,
  DEFAULT_SETTINGS,
  parseSettings,
  selectedScenarios,
  stepStates,
} from "./ui/steps";
import { usePublish } from "./ui/use-publish";

const SETTINGS_KEY = "billing.settings";
const CLOSING_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function BillingWorkspace() {
  const t = useTranslations("billing");
  const f = useFormat();
  const fieldLabel = (key: ManualField) => t(`fields.${key}`);
  const [state, setState] = useState<Awaited<ReturnType<typeof billingState>> | null>(null);
  const [mode, setMode] = useState<SourceMode>("mrr");
  const [source, setSource] = useState<BillingSource | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [fileInfo, setFileInfo] = useState<{ name: string; size: number } | null>(null);
  const [phase, setPhase] = useState<LoadPhase>("idle");
  const [closing, setClosing] = useState("");
  const [settings, setSettings] = useState<BillingSettings>(DEFAULT_SETTINGS);
  const [edits, setEdits] = useState<Edits>({});
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [candidate, setCandidate] = useState<CompletionCandidate | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirmPublish, setConfirmPublish] = useState(false);
  const publisher = usePublish();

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
      .then((next) => {
        setState(next);
        if (!next.versions.length) setMode("import");
      })
      .catch((e) => setError(e.message));
    try {
      const raw = JSON.parse(sessionStorage.getItem(SETTINGS_KEY) ?? "null");
      const stored = Array.isArray(raw?.scenarios) ? raw.scenarios : [];
      setSettings(parseSettings(raw, stored));
    } catch {
      // Pas de stockage de session (navigation privée) : réglages par défaut.
    }
  }, []);
  function changeSettings(next: BillingSettings) {
    setSettings(next);
    try {
      sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Facultatif.
    }
  }

  const versions: VersionInfo[] | null = state
    ? state.versions.map((v) => ({
        id: v.id,
        closingMonth: v.closingMonth,
        validatedAt: v.validatedAt,
        number: v.number,
        validatedBy: v.validatedBy,
      }))
    : null;

  function loaded(next: BillingSource) {
    setSource(next);
    setClosing(next.metadata.closingMonth ?? "");
    setEdits({});
    publisher.reset();
    setPhase("done");
  }
  async function pickVersion(id: string) {
    setVersionId(id);
    setFileInfo(null);
    setPhase("reading");
    setError("");
    try {
      // Durée minimale : l'animation de lecture reste lisible même pour une version légère.
      const [next] = await Promise.all([billingVersion(id), new Promise((r) => setTimeout(r, 700))]);
      loaded(next);
    } catch (e) {
      setPhase("error");
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  async function pickFile(file: File) {
    setVersionId(null);
    setFileInfo({ name: file.name, size: file.size });
    setPhase("reading");
    setError("");
    try {
      const [read] = await Promise.all([
        file.arrayBuffer().then((buffer) => readMrrFile(buffer, file.name)),
        new Promise((r) => setTimeout(r, 700)),
      ]);
      loaded(read.source);
    } catch (e) {
      setPhase("error");
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const reference = useMemo(
    () => (state ? buildInvoiceReference(state.facts.lines, state.facts.snapshot) : null),
    [state],
  );
  const available = useMemo(() => (source ? orderedScenarios(source.metadata.scenarios) : []), [source]);
  const chosen = selectedScenarios(settings, available);
  const closingValid = CLOSING_RE.test(closing);

  const computed = useMemo(() => {
    if (!source || !reference || !state || !closingValid) return null;
    try {
      const result = chosen.length
        ? generateBilling(source, reference, state.manual, {
            closing,
            strict: settings.strict,
            scenarios: chosen,
            paymentDelayMode: settings.paymentDelayMode,
          })
        : null;
      const candidates = completionCandidates(source, reference, state.manual, closing);
      return { result, candidates, error: "" };
    } catch (e) {
      return {
        result: null,
        candidates: [] as CompletionCandidate[],
        error: t("errors.computation", { detail: String(e) }),
      };
    }
    // `t` est stable pour une langue donnée.
    // biome-ignore lint/correctness/useExhaustiveDependencies: dépendances explicites ci-dessous.
  }, [
    source,
    reference,
    state,
    closing,
    closingValid,
    settings.strict,
    settings.paymentDelayMode,
    chosen.join("|"),
  ]);

  const result = computed?.result ?? null;
  const computationError = computed?.error ?? "";
  // Les modifications dont la ligne n'existe plus (régénération) sont abandonnées.
  const forecastsKey = result ? `${result.metadata.generatedRows}|${result.codes.join()}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: clé de régénération.
  useEffect(() => {
    if (result)
      setEdits((current) => (Object.keys(current).length ? pruneEdits(current, result.forecasts) : current));
  }, [forecastsKey]);

  const blockingCount = (result?.errors.length ?? 0) + (computationError ? 1 : 0);
  const steps = stepStates({
    hasSource: !!source && phase !== "reading",
    closingValid,
    computed: !!computed && !computationError && (result !== null || chosen.length === 0),
    blockingCount,
    selectedScenarios: chosen.length,
  });
  const effective = useMemo(
    () => (result ? effectiveForecasts(result.forecasts, edits) : null),
    [result, edits],
  );
  const editedIds = useMemo(() => new Set(Object.keys(edits)), [edits]);

  const blockedReason = !result
    ? null
    : result.errors.length
      ? t("generate.blocked.errors")
      : settings.strict && !result.metadata.complete
        ? t("generate.blocked.incomplete")
        : null;

  async function exportExcel(codes?: string[]) {
    if (!effective || !result) return;
    await run(async () => {
      const wanted = codes ?? result.codes;
      const workbook = await buildForecastWorkbook(
        Object.fromEntries(wanted.map((c) => [c, effective[c] ?? []])),
      );
      await downloadWorkbook(
        workbook,
        codes && codes.length === 1 ? `Revenue-${closing}-${codes[0]}.xlsx` : `Revenue-${closing}.xlsx`,
      );
      toast.success(t("generate.exported"));
    });
  }

  const startPublish = useCallback(() => {
    if (!effective || !result || !source) return;
    let n = 0;
    const lines = result.codes.flatMap((code) =>
      (effective[code] ?? []).map((row) => toRevenueLine(row, ++n, editedIds.has(rowId(row)))),
    );
    const sha = source.metadata.sourceSha256;
    void publisher.start(
      {
        runId: crypto.randomUUID(),
        closingMonth: closing,
        sourceKind: source.metadata.sourceVersionId ? "mrr_version" : "import",
        sourceRef: source.metadata.sourceVersionId ?? source.metadata.sourceName,
        sourceSha256: /^[0-9a-f]{64}$/.test(sha ?? "") ? sha : null,
        options: {
          scenarios: result.codes,
          paymentDelayMode: settings.paymentDelayMode,
          strict: settings.strict,
        },
      },
      lines,
      true,
    );
  }, [effective, result, source, editedIds, closing, settings, publisher]);

  const stepDefs = [
    {
      id: "source" as const,
      ...pick(steps, "source"),
      status: source && phase !== "reading" ? `${source.metadata.sourceName}` : undefined,
      children: (
        <StepSource
          mode={mode}
          onMode={setMode}
          versions={versions}
          selectedVersionId={versionId}
          onPickVersion={pickVersion}
          onFile={pickFile}
          phase={phase}
          source={source}
          fileInfo={fileInfo}
          closing={closing}
          onClosing={setClosing}
          factsCount={state?.facts.snapshot?.rowCount || null}
        />
      ),
    },
    {
      id: "check" as const,
      ...pick(steps, "check"),
      status: result
        ? blockingCount
          ? t("check.statusBlocked", { count: blockingCount })
          : t("check.statusOk")
        : undefined,
      children: source && (
        <StepCheck
          source={source}
          closing={closing}
          result={result}
          computationError={computationError}
          candidates={computed?.candidates ?? []}
          onComplete={(c) => {
            setCandidate(c);
            setValues(Object.fromEntries(Object.entries(c.manual ?? {}).map(([k, v]) => [k, String(v)])));
          }}
        />
      ),
    },
    {
      id: "settings" as const,
      ...pick(steps, "settings"),
      status: t("settings.status", { count: chosen.length }),
      children: (
        <StepSettings
          settings={settings}
          onChange={changeSettings}
          available={available}
          labels={source?.metadata.scenarioLabels ?? {}}
          result={result}
        />
      ),
    },
    {
      id: "generate" as const,
      ...pick(steps, "generate"),
      status: result ? t("generate.status", { rows: f.number(result.metadata.generatedRows, 0) }) : undefined,
      children: result && (
        <StepGenerate
          result={result}
          forecasts={result.forecasts}
          edits={edits}
          onEdits={setEdits}
          scenarioLabels={source?.metadata.scenarioLabels ?? {}}
          blockedReason={blockedReason}
          busy={busy}
          onExportAll={() => exportExcel()}
          onExportScenario={(code) => exportExcel([code])}
          onPublish={() => setConfirmPublish(true)}
          onRefreshOnly={() => void publisher.requestRefresh()}
          onRetryPublish={() => publisher.retry(true)}
          publish={publisher.state}
          explorerOpen={explorerOpen}
          onToggleExplorer={() => setExplorerOpen(!explorerOpen)}
        />
      ),
    },
  ];

  return (
    <div>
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
      {error && (
        <div role="alert" className="glass mb-4 p-4 text-sm text-destructive">
          {error}
        </div>
      )}
      <Stepper steps={stepDefs} />

      <Dialog open={confirmPublish} onOpenChange={setConfirmPublish}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("publish.confirm.title")}</DialogTitle>
            <DialogDescription>
              {t("publish.confirm.description", {
                rows: f.number(result?.metadata.generatedRows ?? 0, 0),
                month: f.month(closing, true),
              })}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{t("publish.quota")}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmPublish(false)}>
              {t("publish.confirm.cancel")}
            </Button>
            <Button
              onClick={() => {
                setConfirmPublish(false);
                startPublish();
              }}
            >
              {t("publish.confirm.go")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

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
            <label key={key} htmlFor={`completion-${key}`} className="block space-y-1 text-sm">
              {fieldLabel(key)}
              {key === "billingMode" ? (
                <select
                  id={`completion-${key}`}
                  className="h-9 w-full rounded border bg-background px-2"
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

function pick(steps: ReturnType<typeof stepStates>, id: "source" | "check" | "settings" | "generate") {
  return { complete: steps.complete[id], locked: steps.locked[id] };
}
