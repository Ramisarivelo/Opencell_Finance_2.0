"use client";

import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { exportCustomers, importCustomers, previewSeed, runSeed } from "../actions";
import { parseCustomerDimension } from "../core/dimension";
import { type ParsedSheet, parseCustomerRows } from "../core/excel";
import type { ClientsState, SeedPreview, SeedSource } from "../core/types";
import { downloadCustomerTemplate, exportCustomersWorkbook, readCustomerWorkbook } from "./excel-io";

const SOURCES: SeedSource[] = ["billing", "facts", "mrr"];

function ResultLine({ stats }: { stats: SeedPreview }) {
  const t = useTranslations("clients.import.seed");
  return (
    <div className="space-y-1 rounded-md border border-border/60 bg-muted/30 p-3 text-sm">
      <p className="text-ink">
        {t("result", {
          customers: stats.customersCreated,
          updated: stats.customersUpdated,
          lines: stats.linesCreated,
          aliases: stats.aliasesAdded,
        })}
      </p>
      {stats.aliasConflicts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("conflicts", {
            count: stats.aliasConflicts.length,
            names: stats.aliasConflicts.slice(0, 8).join(", "),
          })}
        </p>
      )}
    </div>
  );
}

/** Amorçage depuis les données existantes et import / export Excel de la base clients. */
export function ImportPanel({
  canEdit,
  onState,
}: {
  canEdit: boolean;
  onState: (state: ClientsState) => void;
}) {
  const t = useTranslations("clients.import");
  const [sources, setSources] = useState<SeedSource[]>(["billing", "facts", "mrr"]);
  const [busy, setBusy] = useState<"preview" | "apply" | "read" | "import" | "export" | null>(null);
  const [seedPreview, setSeedPreview] = useState<SeedPreview | null>(null);
  const [parsed, setParsed] = useState<ParsedSheet | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [importPreview, setImportPreview] = useState<SeedPreview | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const toggle = (source: SeedSource, on: boolean) => {
    setSeedPreview(null);
    setSources((prev) => (on ? [...new Set([...prev, source])] : prev.filter((s) => s !== source)));
  };

  async function seed(apply: boolean) {
    setBusy(apply ? "apply" : "preview");
    try {
      if (!apply) {
        const result = await previewSeed(sources);
        if (!result.ok) return void toast.error(result.error);
        setSeedPreview(result.data);
        return;
      }
      const result = await runSeed(sources);
      if (!result.ok) return void toast.error(result.error);
      setSeedPreview(result.data.stats);
      onState(result.data.state);
      toast.success(t("seed.done"));
    } finally {
      setBusy(null);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy("read");
    setParsed(null);
    setImportPreview(null);
    try {
      const read = await readCustomerWorkbook(file);
      setParsed(
        read.format === "dimension" ? parseCustomerDimension(read.sheets) : parseCustomerRows(read.rows),
      );
    } catch (error) {
      toast.error(t("excel.readError", { message: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function runImport(dryRun: boolean) {
    if (!parsed) return;
    setBusy("import");
    try {
      const result = await importCustomers({ overwrite, dryRun, customers: parsed.batch.customers });
      if (!result.ok) return void toast.error(result.error);
      setImportPreview(result.data.stats);
      if (!dryRun && result.data.state) {
        onState(result.data.state);
        toast.success(t("excel.done"));
      }
    } finally {
      setBusy(null);
    }
  }

  async function exportAll() {
    setBusy("export");
    try {
      const customers = await exportCustomers();
      await exportCustomersWorkbook(customers, t("excel.sheetName"));
      toast.success(t("excel.exported", { count: customers.length }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  const lineCount = parsed?.batch.customers.reduce((n, c) => n + c.lines.length, 0) ?? 0;

  return (
    <div className="space-y-6">
      <section className="glass space-y-4 p-4">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("seed.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("seed.description")}</p>
        </div>
        <div className="space-y-3">
          {SOURCES.map((source) => (
            <label key={source} className="flex items-start gap-2.5 text-sm">
              <Checkbox
                checked={sources.includes(source)}
                disabled={!canEdit}
                onCheckedChange={(checked) => toggle(source, checked === true)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium text-ink">{t(`seed.sources.${source}`)}</span>
                <span className="block text-xs text-muted-foreground">{t(`seed.sources.${source}Help`)}</span>
              </span>
            </label>
          ))}
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={busy !== null || sources.length === 0}
              onClick={() => void seed(false)}
            >
              {busy === "preview" ? t("seed.previewing") : t("seed.preview")}
            </Button>
            <Button disabled={busy !== null || sources.length === 0} onClick={() => void seed(true)}>
              {busy === "apply" ? t("seed.applying") : t("seed.apply")}
            </Button>
            {sources.length === 0 && <span className="text-xs text-muted-foreground">{t("seed.none")}</span>}
          </div>
        )}
        {seedPreview && <ResultLine stats={seedPreview} />}
      </section>

      <section className="glass space-y-4 p-4">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("excel.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("excel.description")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xlsm"
                className="sr-only"
                id="clients-import-file"
                onChange={(e) => void onFile(e.target.files?.[0])}
              />
              <Button variant="outline" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
                <Upload aria-hidden /> {busy === "read" ? t("excel.reading") : t("excel.choose")}
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() => void downloadCustomerTemplate(t("excel.sheetName"))}
          >
            <FileSpreadsheet aria-hidden /> {t("excel.template")}
          </Button>
          <Button variant="ghost" disabled={busy !== null} onClick={() => void exportAll()}>
            <Download aria-hidden /> {t("excel.export")}
          </Button>
        </div>

        {parsed && (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              {parsed.format === "dimension"
                ? t("excel.recognizedSheets", { columns: parsed.recognized.join(", ") })
                : t("excel.recognized", { columns: parsed.recognized.join(", ") })}
            </p>
            {parsed.format === "dimension" && (
              <p className="text-xs text-muted-foreground">{t("excel.dimensionHelp")}</p>
            )}
            {parsed.batch.customers.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("excel.noCustomers")}</p>
            ) : (
              <p className="text-sm text-ink">
                {t("excel.summary", {
                  customers: parsed.batch.customers.length,
                  lines: lineCount,
                  rows: parsed.rows,
                })}
              </p>
            )}
            {parsed.problems.length > 0 && (
              <div className="space-y-1 rounded-md border border-border/60 p-3">
                <Badge variant="warning">{t("excel.problems", { count: parsed.problems.length })}</Badge>
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {parsed.problems.slice(0, 10).map((problem) => (
                    <li key={`${problem.row}-${problem.message}`}>
                      {t("excel.problemRow", { row: problem.row, message: problem.message })}
                    </li>
                  ))}
                  {parsed.problems.length > 10 && (
                    <li>{t("excel.moreProblems", { count: parsed.problems.length - 10 })}</li>
                  )}
                </ul>
              </div>
            )}
            {parsed.batch.customers.length > 0 && canEdit && (
              <>
                <label className="flex items-start gap-2.5 text-sm">
                  <Switch
                    checked={overwrite}
                    onCheckedChange={(checked) => {
                      setOverwrite(checked);
                      setImportPreview(null);
                    }}
                  />
                  <span>
                    <span className="font-medium text-ink">{t("excel.overwrite")}</span>
                    <span className="block text-xs text-muted-foreground">{t("excel.overwriteHelp")}</span>
                  </span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" disabled={busy !== null} onClick={() => void runImport(true)}>
                    {t("excel.preview")}
                  </Button>
                  <Button disabled={busy !== null} onClick={() => void runImport(false)}>
                    {busy === "import" ? t("excel.applying") : t("excel.apply")}
                  </Button>
                </div>
              </>
            )}
            {importPreview && <ResultLine stats={importPreview} />}
          </div>
        )}
      </section>
    </div>
  );
}
