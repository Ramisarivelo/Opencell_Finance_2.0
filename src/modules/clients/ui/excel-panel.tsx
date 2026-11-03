"use client";

import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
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
import { Switch } from "@/components/ui/switch";
import { useFormat } from "@/i18n/use-format";
import { exportRows, importFlat } from "../actions";
import { type ParsedSheet, parseFlatRows } from "../core/excel";
import type { ApplyStats, ClientsState } from "../core/types";
import { ProblemsList, StatsView } from "./build-result";
import { downloadClientsTemplate, exportClientsWorkbook, readFlatWorkbook } from "./excel-io";
import { jsonBytes, MAX_PAYLOAD_BYTES, useActionRunner } from "./shared";

type Parsed = { fileName: string; sheet: ParsedSheet; bytes: number };

/**
 * Classeur Excel de la base : modèle, export (généré dans le navigateur) et import d'un classeur « à plat »
 * (une ligne par ligne de facturation). Le fichier est lu dans le navigateur ; le serveur ne reçoit que les
 * données structurées.
 */
export function ExcelPanel({
  canEdit,
  onState,
}: {
  canEdit: boolean;
  onState: (state: ClientsState) => void;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const run = useActionRunner();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"read" | "preview" | "import" | "export" | null>(null);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [outcome, setOutcome] = useState<{ applied: boolean; stats: ApplyStats } | null>(null);
  const [confirm, setConfirm] = useState(false);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy("read");
    setParsed(null);
    setOutcome(null);
    try {
      const { rows } = await readFlatWorkbook(file);
      const sheet = parseFlatRows(rows);
      setParsed({ fileName: file.name, sheet, bytes: jsonBytes(sheet.seed) });
    } catch (error) {
      toast.error(t("excel.readError", { message: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function runImport(dryRun: boolean) {
    if (!parsed) return;
    setConfirm(false);
    setBusy(dryRun ? "preview" : "import");
    try {
      const result = await run(() => importFlat({ overwrite, dryRun, seed: parsed.sheet.seed }));
      if (!result.ok) return;
      setOutcome({ applied: !dryRun, stats: result.data.stats });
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
      const rows = await exportRows();
      await exportClientsWorkbook(rows, t("excel.sheetName"));
      toast.success(t("excel.exported", { count: Math.max(0, rows.length - 1) }));
    } catch (error) {
      toast.error(
        t("excel.exportError", { message: error instanceof Error ? error.message : String(error) }),
      );
    } finally {
      setBusy(null);
    }
  }

  async function downloadTemplate() {
    try {
      await downloadClientsTemplate(t("excel.sheetName"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  const seed = parsed?.sheet.seed;
  const hasData = seed !== undefined && (seed.endCustomers.length > 0 || seed.billables.length > 0);
  const tooLarge = parsed !== null && parsed.bytes > MAX_PAYLOAD_BYTES;

  return (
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
              tabIndex={-1}
              aria-label={t("excel.choose")}
              onChange={(event) => void onFile(event.target.files?.[0])}
            />
            <Button variant="outline" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
              <Upload aria-hidden /> {busy === "read" ? t("excel.reading") : t("excel.choose")}
            </Button>
          </>
        )}
        <Button variant="ghost" disabled={busy !== null} onClick={() => void downloadTemplate()}>
          <FileSpreadsheet aria-hidden /> {t("excel.template")}
        </Button>
        <Button variant="ghost" disabled={busy !== null} onClick={() => void exportAll()}>
          <Download aria-hidden /> {busy === "export" ? t("excel.exporting") : t("excel.export")}
        </Button>
      </div>

      {parsed && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-ink">{parsed.fileName}</p>
          {parsed.sheet.recognized.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t("excel.recognized", { columns: parsed.sheet.recognized.join(", ") })}
            </p>
          )}
          {hasData && seed ? (
            <p className="text-sm text-ink">
              {t("excel.summary", {
                ends: seed.endCustomers.length,
                billables: seed.billables.length,
                lines: seed.lines.length,
                rows: parsed.sheet.rows,
              })}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{t("excel.nothing")}</p>
          )}
          <ProblemsList problems={parsed.sheet.problems} />
          {tooLarge && (
            <p className="text-sm text-destructive">{t("excel.tooLarge", { size: f.size(parsed.bytes) })}</p>
          )}
          {canEdit && hasData && !tooLarge && (
            <>
              <label className="flex items-start gap-2.5 text-sm">
                <Switch
                  checked={overwrite}
                  onCheckedChange={(checked) => {
                    setOverwrite(checked);
                    setOutcome(null);
                  }}
                />
                <span>
                  <span className="font-medium text-ink">{t("excel.overwrite")}</span>
                  <span className="block text-xs text-muted-foreground">{t("excel.overwriteHelp")}</span>
                </span>
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" disabled={busy !== null} onClick={() => void runImport(true)}>
                  {busy === "preview" ? t("excel.previewing") : t("excel.preview")}
                </Button>
                <Button
                  disabled={busy !== null}
                  onClick={() => (overwrite ? setConfirm(true) : void runImport(false))}
                >
                  {busy === "import" ? t("excel.importing") : t("excel.import")}
                </Button>
              </div>
            </>
          )}
          {outcome && (
            <output className="block space-y-3 rounded-md border border-border/60 bg-muted/30 p-4">
              <h3 className="font-heading text-sm font-semibold text-ink">
                {outcome.applied ? t("excel.resultApplied") : t("excel.resultPreview")}
              </h3>
              <StatsView stats={outcome.stats} />
            </output>
          )}
        </div>
      )}

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("excel.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("excel.confirmBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void runImport(false)}>{t("excel.import")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
