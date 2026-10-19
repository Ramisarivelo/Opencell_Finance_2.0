"use client";

import { Copy, DatabaseZap, FilePlus2, FileSpreadsheet, Loader2, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { addMonths } from "@/lib/core/dates";
import { cn } from "@/lib/utils";
import type { CreateInput, MrrState } from "../server/actions";
import type { VersionListItem } from "../server/repository";
import { type ImportedMrr, parseMrrWorkbook } from "../workbook";
import { useAmounts } from "./use-amounts";

type Mode = CreateInput["mode"];

const MODES: { value: Mode; icon: typeof FilePlus2 }[] = [
  { value: "empty", icon: FilePlus2 },
  { value: "facts", icon: DatabaseZap },
  { value: "import", icon: FileSpreadsheet },
  { value: "duplicate", icon: Copy },
];

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

/** Codes de source de clôture traduits (`wbImport.closingSource`) ; toute autre valeur s'affiche telle quelle. */
const CLOSING_SOURCES = new Set(["chosen", "fileNameClosing", "fileName", "forced", "sheets", "Summary"]);

const bold = (chunks: ReactNode) => <strong>{chunks}</strong>;
const figure = (chunks: ReactNode) => <span className="figure">{chunks}</span>;

export function CreateDialog({
  open,
  onOpenChange,
  versions,
  factsAvailable,
  forecast,
  onRefreshForecast,
  initialMode = "empty",
  initialSource,
  busy,
  onCreate,
  onOpenVersion,
  onDeleteDraft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versions: VersionListItem[];
  factsAvailable: boolean;
  forecast: MrrState["forecast"];
  onRefreshForecast: () => Promise<void>;
  initialMode?: Mode;
  initialSource?: string | null;
  busy: boolean;
  onCreate: (input: CreateInput) => Promise<boolean>;
  onOpenVersion: (id: string) => void;
  onDeleteDraft: (id: string) => Promise<boolean>;
}) {
  const t = useTranslations("mrr.create");
  const locale = useLocale();
  const lang = locale === "en" ? "en" : "fr";
  const { f } = useAmounts();
  const id = useId();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [closing, setClosing] = useState(addMonths(new Date().toISOString().slice(0, 7), -1));
  const [label, setLabel] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ImportedMrr | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [forecastBusy, setForecastBusy] = useState(false);
  const [forecastError, setForecastError] = useState("");
  const [confirmDraft, setConfirmDraft] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: réinitialisation à l'ouverture seulement.
  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setLabel("");
    setFile(null);
    setParsed(null);
    setParseError("");
    setConfirmDraft(null);
    setSourceId(initialSource ?? versions[0]?.id ?? "");
    const source = versions.find((v) => v.id === initialSource);
    if (source) setClosing(source.closingMonth);
  }, [open, initialMode, initialSource]);

  async function pick(next: File | null) {
    setFile(next);
    setParsed(null);
    setParseError("");
    if (!next) return;
    setParsing(true);
    try {
      const result = await parseMrrWorkbook(next, next.name, { lang });
      setParsed(result);
      if (result.closingMonth) setClosing(result.closingMonth);
    } catch (e) {
      setParseError(e instanceof Error ? e.message : t("import.unreadable"));
    } finally {
      setParsing(false);
    }
  }

  const tSource = useTranslations("mrr.wbImport.closingSource");
  const closingSourceText = parsed?.closingSource
    ? CLOSING_SOURCES.has(parsed.closingSource)
      ? tSource(parsed.closingSource)
      : parsed.closingSource
    : "";
  const source = versions.find((v) => v.id === sourceId);
  const effectiveClosing = mode === "duplicate" && source ? source.closingMonth : closing;
  const sameMonth = useMemo(
    () => versions.filter((v) => v.closingMonth === effectiveClosing && v.status !== "ARCHIVED"),
    [versions, effectiveClosing],
  );
  const drafts = sameMonth.filter((v) => v.status === "DRAFT");
  const nextNumber =
    mode === "duplicate" && source
      ? Math.max(...versions.filter((v) => v.mrrId === source.mrrId).map((v) => v.number)) + 1
      : Math.max(0, ...versions.filter((v) => v.mrrId === sameMonth[0]?.mrrId).map((v) => v.number)) + 1;
  const ready =
    mode === "empty" ||
    (mode === "facts" && factsAvailable) ||
    (mode === "import" && parsed !== null && /^\d{4}-\d{2}$/.test(closing)) ||
    (mode === "duplicate" && source !== undefined);

  async function submit() {
    const ok = await onCreate({
      mode,
      closingMonth: effectiveClosing,
      label: label.trim() || undefined,
      imported: mode === "import" ? parsed?.content : undefined,
      reconciliation:
        mode === "import" && parsed
          ? {
              comparedMonths: parsed.reconciliation.comparedMonths,
              matchingMonths: parsed.reconciliation.matchingMonths,
              closingMismatches: parsed.reconciliation.closingMismatches,
              differenceCount: parsed.reconciliation.differenceCount,
              categories: parsed.reconciliation.categories.map(({ category, count, amount }) => ({
                category,
                count,
                amount,
              })),
            }
          : undefined,
      sourceVersionId: mode === "duplicate" ? sourceId : undefined,
    });
    if (ok) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-4 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <div role="radiogroup" aria-label={t("startingPoint")} className="grid gap-2 sm:grid-cols-2">
          {MODES.map((m) => {
            const disabled =
              (m.value === "facts" && !factsAvailable) || (m.value === "duplicate" && versions.length === 0);
            return (
              // biome-ignore lint/a11y/useSemanticElements: cartes de choix, boutons radio stylés.
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={mode === m.value}
                disabled={disabled}
                onClick={() => setMode(m.value)}
                className={cn(
                  "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
                  mode === m.value ? "border-brand bg-brand-tint/50" : "hover:bg-muted/60",
                )}
              >
                <m.icon className="mt-0.5 size-5 shrink-0 text-brand-text" aria-hidden strokeWidth={1.8} />
                <span className="min-w-0">
                  <span className="block font-medium text-ink">{t(`mode.${m.value}.title`)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {disabled && m.value === "facts" ? t("mode.factsDisabled") : t(`mode.${m.value}.hint`)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {mode === "facts" && (
          <div className="space-y-2 rounded-lg border bg-card/60 p-3 text-sm">
            <p className="font-medium text-ink">{t("facts.loaded")}</p>
            <ul className="list-disc space-y-1 pl-5 text-xs text-ink-2">
              <li>{t.rich("facts.actualItem", { b: bold })}</li>
              <li>{t.rich("facts.forecastItem", { b: bold })}</li>
              <li>{t("facts.movementsItem")}</li>
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={forecastBusy}
                onClick={async () => {
                  setForecastBusy(true);
                  setForecastError("");
                  try {
                    await onRefreshForecast();
                  } catch (e) {
                    setForecastError(e instanceof Error ? e.message : t("facts.extractFailed"));
                  } finally {
                    setForecastBusy(false);
                  }
                }}
              >
                {forecastBusy ? (
                  <Loader2 className="animate-spin" aria-hidden />
                ) : (
                  <DatabaseZap aria-hidden />
                )}{" "}
                {t("facts.refresh")}
              </Button>
              <span className="text-xs text-muted-foreground">
                {forecast.available
                  ? t("facts.extracted", {
                      count: forecast.rowCount,
                      date: new Date(forecast.fetchedAt as string).toLocaleString(
                        lang === "fr" ? "fr-FR" : "en-GB",
                        { dateStyle: "short", timeStyle: "short" },
                      ),
                    })
                  : t("facts.none")}
              </span>
            </div>
            {forecastError && (
              <p role="alert" className="rounded-md bg-warning-tint p-2 text-xs text-warning">
                {forecastError} {t("facts.errorSuffix")}
              </p>
            )}
            {forecast.warnings.map((w) => (
              <p key={w} className="text-xs text-warning">
                {w}
              </p>
            ))}
            {forecast.available && forecast.discovery.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer text-brand-text">
                  {t("facts.discovery", { count: forecast.discovery.length })}
                </summary>
                <table className="mt-1 w-full">
                  <thead>
                    <tr className="text-left text-muted-foreground">
                      <th className="py-0.5 font-medium">{t("facts.colSource")}</th>
                      <th className="font-medium">{t("facts.colTransType")}</th>
                      <th className="font-medium">{t("facts.colScenario")}</th>
                      <th className="text-right font-medium">{t("facts.colRows")}</th>
                      <th className="pl-2 font-medium">{t("facts.colUsage")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {forecast.discovery.map((d) => (
                      <tr key={`${d.source}|${d.transType}|${d.scenario}`}>
                        <td className="py-0.5">{d.source ?? "—"}</td>
                        <td>{d.transType ?? "—"}</td>
                        <td>{d.scenario ?? "—"}</td>
                        <td className="figure text-right">{d.rows}</td>
                        <td className="pl-2">{d.real ? t("facts.usageActual") : t("facts.usageForecast")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </div>
        )}

        {mode === "import" && (
          <div className="space-y-2 rounded-lg border bg-card/60 p-3">
            <label htmlFor={`${id}-file`} className="text-sm font-medium text-ink">
              {t("import.workbook")}
            </label>
            <Input
              id={`${id}-file`}
              type="file"
              accept=".xlsx,.xlsm"
              onChange={(e) => pick(e.target.files?.[0] ?? null)}
            />
            <p className="text-xs text-muted-foreground">{t("import.formats")}</p>
            {parsing && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> {t("import.reading")}
              </p>
            )}
            {parseError && (
              <p
                role="alert"
                className="whitespace-pre-line rounded-md bg-danger-tint p-2 text-sm text-destructive"
              >
                {parseError}
              </p>
            )}
            {parsed && (
              <div className="space-y-1.5 rounded-md bg-success-tint p-2.5 text-sm text-ink">
                <p className="font-medium text-success">
                  {t("import.fileFormat", {
                    name: file?.name ?? "",
                    format: parsed.format === "v2" ? t("import.formatV2") : t("import.formatV6"),
                  })}
                </p>
                <ul className="text-xs text-ink-2">
                  {parsed.scenarios.map((s) => (
                    <li key={s.code}>
                      <span className="figure">{s.code}</span> ·{" "}
                      {t("import.scenarioLine", { label: s.label, lines: s.lines })}
                    </li>
                  ))}
                  <li>{t("import.psRows", { count: parsed.psRows })}</li>
                  <li>
                    {t("import.closingLine", {
                      month: parsed.closingMonth
                        ? f.month(parsed.closingMonth, true)
                        : t("import.closingUndetected"),
                      start: f.month(parsed.content.horizon.start),
                      end: f.month(parsed.content.horizon.end),
                    })}
                    {parsed.closingSource
                      ? t("import.closingSourceSuffix", { source: closingSourceText })
                      : ""}
                  </li>
                </ul>
                {parsed.warnings.slice(0, 2).map((w) => (
                  <p key={w} className="text-xs text-warning">
                    {w.length > 220 ? `${w.slice(0, 220)}…` : w}
                  </p>
                ))}
              </div>
            )}
            {parsed && <ReconciliationPreview report={parsed.reconciliation} />}
            {factsAvailable ? (
              <p className="rounded-md bg-info-tint p-2 text-xs text-info">{t("import.alignedNote")}</p>
            ) : (
              <p className="rounded-md bg-warning-tint p-2 text-xs text-warning">{t("import.noFactsNote")}</p>
            )}
          </div>
        )}

        {mode === "duplicate" && (
          <label className="block space-y-1 text-sm font-medium text-ink">
            {t("duplicateLabel")}
            <select className={field} value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {f.month(v.closingMonth)} · v{v.number}
                  {v.label ? ` « ${v.label} »` : ""} · {t(`status.${v.status}`)}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          {mode !== "duplicate" && (
            <div className="space-y-1">
              <label htmlFor={`${id}-closing`} className="text-sm font-medium text-ink">
                {t("closingMonth")}
              </label>
              <Input
                id={`${id}-closing`}
                type="month"
                value={closing}
                onChange={(e) => setClosing(e.target.value)}
              />
              <span className="block text-xs font-normal text-muted-foreground">{t("closingHint")}</span>
            </div>
          )}
          <div className={cn("space-y-1", mode === "duplicate" && "sm:col-span-2")}>
            <label htmlFor={`${id}-label`} className="text-sm font-medium text-ink">
              {t("versionName")}
            </label>
            <Input
              id={`${id}-label`}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("versionPlaceholder")}
              maxLength={120}
            />
          </div>
        </div>

        {mode !== "duplicate" && sameMonth.length > 0 && (
          <div
            className={cn(
              "space-y-2 rounded-lg border p-3 text-sm",
              drafts.length ? "border-warning/40 bg-warning-tint/60" : "bg-muted/50",
            )}
          >
            <p className="flex items-start gap-2 font-medium text-ink">
              {drafts.length > 0 && (
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              )}
              <span>
                {t("existsFor", {
                  what:
                    sameMonth.length === 1 ? t("existsOne") : t("existsMany", { count: sameMonth.length }),
                  month: f.month(effectiveClosing, true),
                })}
              </span>
            </p>
            <ul className="space-y-1.5">
              {sameMonth.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2">
                  <span className="figure font-medium">v{v.number}</span>
                  {v.label && <span className="text-ink-2">« {v.label} »</span>}
                  <Badge variant={v.status === "VALIDATED" ? "success" : "warning"}>
                    {t(`status.${v.status}`)}
                  </Badge>
                  {v.status === "DRAFT" && (
                    <span className="ml-auto flex flex-wrap gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onOpenVersion(v.id);
                          onOpenChange(false);
                        }}
                      >
                        {t("resume")}
                      </Button>
                      {confirmDraft === v.id ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={async () => {
                            await onDeleteDraft(v.id);
                            setConfirmDraft(null);
                          }}
                        >
                          {t("confirmDelete")}
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDraft(v.id)}>
                          {t("deleteDraft")}
                        </Button>
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">{t("alsoCreate", { number: nextNumber })}</p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || !ready}>
            {busy ? t("creating") : t("submit", { number: nextNumber })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReconciliationPreview({ report }: { report: ImportedMrr["reconciliation"] }) {
  const t = useTranslations("mrr.create.recon");
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-1.5 rounded-md border bg-card p-2.5 text-xs">
      <p className="font-medium text-ink">{t("title")}</p>
      <p className="text-muted-foreground">{t("note")}</p>
      <p>
        {t.rich("summary", {
          matching: report.matchingMonths,
          compared: report.comparedMonths,
          differences: report.differenceCount,
          figure,
        })}
        {report.closingMismatches === 0 ? (
          <span className="text-success">{t("closingOk")}</span>
        ) : (
          <span className="text-destructive">{t("closingKo", { count: report.closingMismatches })}</span>
        )}
      </p>
      {report.categories.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-ink-2">
          {report.categories.map((c) => (
            <li key={c.category}>
              <span className="figure">{c.count}</span> × {t(`category.${c.category}`)}
            </li>
          ))}
        </ul>
      )}
      {report.differences.length > 0 && (
        <>
          <button
            type="button"
            className="text-brand-text underline-offset-2 hover:underline"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? t("hide") : t("show")}
          </button>
          {open && (
            <ul className="max-h-40 space-y-0.5 overflow-y-auto">
              {report.differences.slice(0, 40).map((d) => (
                <li key={`${d.scenario}|${d.month}|${d.projectCode}`} className="figure">
                  {t("diffLine", {
                    scenario: d.scenario,
                    month: d.month,
                    code: d.projectCode,
                    daxType: d.daxType,
                    daxAmount: d.daxAmount,
                    newMrr: d.file.newMrr,
                    upsell: d.file.upsell,
                    downsell: d.file.downsell,
                    churn: d.file.churn,
                  })}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
