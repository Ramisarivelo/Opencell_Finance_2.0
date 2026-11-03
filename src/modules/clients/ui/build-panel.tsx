"use client";

import { Database, TriangleAlert, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { FactRevenueRefreshButton } from "@/components/shared/fact-revenue-refresh-button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useFormat } from "@/i18n/use-format";
import { cn } from "@/lib/utils";
import { previewBuild, runBuild } from "../actions";
import { type DimensionData, type ImportProblem, parseCustomerDimension } from "../core/dimension";
import type { BuildPreview, BuildSources, ClientsState } from "../core/types";
import { BuildResult, ProblemsList } from "./build-result";
import { readDimensionWorkbook } from "./excel-io";
import { formatTimestamp, jsonBytes, MAX_PAYLOAD_BYTES, useActionRunner } from "./shared";

const SOURCE_KEYS = ["facts", "mrr", "billing", "legacy"] as const;

type Dimension = {
  fileName: string;
  data: DimensionData;
  problems: ImportProblem[];
  recognized: string[];
  bytes: number;
};

/**
 * Construction de la base : Fact_Revenue (dernier instantané) est la base ; les versions MRR, les compléments
 * de facturation, la première version de la base et le classeur « référentiel clients et projets »
 * l'enrichissent. Une valeur déjà saisie n'est jamais écrasée : on peut relancer sans risque.
 */
export function BuildPanel({
  snapshot,
  canEdit,
  onState,
  onRefreshed,
}: {
  snapshot: ClientsState["snapshot"];
  canEdit: boolean;
  onState: (state: ClientsState) => void;
  /** L'instantané Fact_Revenue vient d'être actualisé. */
  onRefreshed: () => void;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const run = useActionRunner();
  const fileRef = useRef<HTMLInputElement>(null);
  const [sources, setSources] = useState<BuildSources>({
    facts: true,
    mrr: true,
    billing: true,
    legacy: false,
  });
  const [dimension, setDimension] = useState<Dimension | null>(null);
  const [busy, setBusy] = useState<"read" | "preview" | "build" | null>(null);
  const [result, setResult] = useState<{
    built: boolean;
    preview: BuildPreview;
    requested: BuildSources & { dimension: boolean };
  } | null>(null);
  const [confirm, setConfirm] = useState(false);

  const noSnapshot = sources.facts && snapshot === null;
  const tooLarge = dimension !== null && dimension.bytes > MAX_PAYLOAD_BYTES;
  const noSource = !dimension && !SOURCE_KEYS.some((key) => sources[key]);
  const blocked = busy !== null || noSnapshot || tooLarge || noSource;
  const reason = noSnapshot
    ? t("build.noSnapshotHint")
    : tooLarge
      ? t("build.dimension.tooLarge", { size: f.size(dimension?.bytes ?? 0) })
      : noSource
        ? t("build.noSource")
        : null;

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy("read");
    setResult(null);
    try {
      const read = await readDimensionWorkbook(file);
      if (!read) {
        toast.error(t("build.dimension.notDimension"));
        return;
      }
      const parsed = parseCustomerDimension(read.sheets);
      setDimension({
        fileName: file.name,
        data: parsed.data,
        problems: parsed.problems,
        recognized: parsed.recognized,
        bytes: jsonBytes(parsed.data),
      });
    } catch (error) {
      toast.error(t("excel.readError", { message: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function execute(build: boolean) {
    setConfirm(false);
    setBusy(build ? "build" : "preview");
    const requested = { ...sources, dimension: dimension !== null };
    const input = { sources, dimension: dimension?.data ?? null };
    try {
      if (build) {
        const outcome = await run(() => runBuild(input));
        if (!outcome.ok) return;
        onState(outcome.data.state);
        setResult({ built: true, preview: outcome.data.preview, requested });
        toast.success(t("build.done"));
      } else {
        const outcome = await run(() => previewBuild(input));
        if (outcome.ok) setResult({ built: false, preview: outcome.data, requested });
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="glass space-y-4 p-4">
      <div>
        <h2 className="font-heading text-base font-semibold text-ink">{t("build.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("build.description")}</p>
      </div>

      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-md px-3 py-2 text-sm",
          snapshot ? "bg-info-tint text-info" : "bg-warning-tint text-warning",
        )}
      >
        <p className="flex items-start gap-2">
          {snapshot ? (
            <Database className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} aria-hidden />
          ) : (
            <TriangleAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} aria-hidden />
          )}
          {snapshot
            ? t("build.snapshot", {
                date: formatTimestamp(snapshot.fetchedAt),
                count: f.number(snapshot.rowCount, 0),
              })
            : t("build.noSnapshot")}
        </p>
        {canEdit && <FactRevenueRefreshButton variant="outline" onRefreshed={onRefreshed} />}
      </div>

      {canEdit ? (
        <>
          <div className="space-y-3">
            {SOURCE_KEYS.map((key) => (
              <label key={key} className="flex items-start gap-2.5 text-sm">
                <Checkbox
                  checked={sources[key]}
                  disabled={busy !== null}
                  onCheckedChange={(checked) => {
                    setSources((prev) => ({ ...prev, [key]: checked === true }));
                    setResult(null);
                  }}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium text-ink">{t(`build.sources.${key}`)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t(`build.sources.${key}_help`)}
                  </span>
                </span>
              </label>
            ))}
          </div>

          <div className="space-y-2 rounded-md border border-border/60 p-3">
            <div>
              <p className="text-sm font-medium text-ink">{t("build.dimension.title")}</p>
              <p className="text-xs text-muted-foreground">{t("build.dimension.help")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xlsm"
                className="sr-only"
                tabIndex={-1}
                aria-label={t("build.dimension.choose")}
                onChange={(event) => void onFile(event.target.files?.[0])}
              />
              <Button variant="outline" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden />{" "}
                {busy === "read" ? t("build.dimension.reading") : t("build.dimension.choose")}
              </Button>
              {dimension && (
                <>
                  <span className="text-sm text-ink">{dimension.fileName}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => {
                      setDimension(null);
                      setResult(null);
                    }}
                  >
                    {t("build.dimension.remove")}
                  </Button>
                </>
              )}
            </div>
            {dimension && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  {t("build.dimension.recognized", { sheets: dimension.recognized.join(", ") || "—" })}
                </p>
                <p className="text-sm text-ink">
                  {t("build.dimension.summary", {
                    ends: dimension.data.endCustomers.length,
                    projects: dimension.data.projects.length,
                    billables: dimension.data.billables.length,
                    pennylane: dimension.data.pennylane.length,
                  })}
                </p>
                <ProblemsList problems={dimension.problems} />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={blocked} onClick={() => void execute(false)}>
              {busy === "preview" ? t("build.previewing") : t("build.preview")}
            </Button>
            <Button disabled={blocked} onClick={() => setConfirm(true)}>
              {busy === "build" ? t("build.building") : t("build.run")}
            </Button>
            {reason && <span className="text-xs text-muted-foreground">{reason}</span>}
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("build.readOnly")}</p>
      )}

      {result && <BuildResult built={result.built} preview={result.preview} requested={result.requested} />}

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("build.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("build.confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void execute(true)}>{t("build.run")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
