"use client";

import { Download, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { todayParis } from "@/lib/core/dates";
import { downloadWorkbook, newWorkbook } from "@/lib/excel/workbook";

type TableKey = "fact_revenue" | "fact_revenue_monthly";

const TABLES: { key: TableKey; sheet: string }[] = [
  { key: "fact_revenue", sheet: "Fact_Revenue" },
  { key: "fact_revenue_monthly", sheet: "Fact_Revenue_Monthly" },
];

type Partition = { kind: "all" } | { kind: "prefix"; value: string } | { kind: "exact"; value: string };

type Plan = {
  columns: string[];
  rowCount: number;
  partitionColumn: string | null;
  partitions: Partition[];
};

type Cell = string | number | boolean | null;

// Nombre maximal de lignes d'une feuille Excel, en-tête comprise.
const EXCEL_MAX_ROWS = 1_048_576;

/** DAX renvoie les dates en `AAAA-MM-JJT00:00:00` : converties en vraies dates Excel (UTC, sans décalage). */
const DAX_DATE = /^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0+)?Z?$/;

function toCell(value: Cell): Cell | Date {
  if (typeof value !== "string") return value;
  const match = DAX_DATE.exec(value);
  return match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : value;
}

async function post(table: TableKey, payload: object): Promise<Response> {
  return fetch("/api/powerbi/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ table, ...payload }),
  });
}

async function fetchPlan(table: TableKey): Promise<Plan> {
  const response = await post(table, { step: "plan" });
  const body = (await response.json().catch(() => ({}))) as Plan & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "Lecture Power BI impossible.");
  return body;
}

/** Lit le flux NDJSON d'une partition et transmet chaque lot de lignes. */
async function readPartition(
  table: TableKey,
  plan: Plan,
  partition: Partition,
  onRows: (rows: Cell[][]) => void,
): Promise<void> {
  const response = await post(table, { step: "rows", partitionColumn: plan.partitionColumn, partition });
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? "Lecture Power BI impossible.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const message = JSON.parse(line) as { type: string; rows?: Cell[][]; error?: string };
    if (message.type === "rows") onRows(message.rows ?? []);
    else if (message.type === "error") throw new Error(message.error ?? "Lecture Power BI impossible.");
    else if (message.type === "done") finished = true;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) handle(line);
  }
  handle(buffer);
  if (!finished) throw new Error("Lecture interrompue avant la fin (délai dépassé ?). Relancer l'export.");
}

/** Exporte une table du modèle Power BI en .xlsx, généré dans le navigateur. */
async function exportTable(table: TableKey, sheet: string, onProgress: (text: string) => void) {
  const plan = await fetchPlan(table);
  if (plan.rowCount === 0) throw new Error(`${sheet} est vide.`);
  if (plan.rowCount + 1 > EXCEL_MAX_ROWS) {
    throw new Error(`${sheet} compte ${plan.rowCount} lignes : plus qu'une feuille Excel n'en accepte.`);
  }
  const workbook = await newWorkbook();
  const worksheet = workbook.addWorksheet(sheet, { views: [{ state: "frozen", ySplit: 1 }] });
  worksheet.addRow(plan.columns);
  const header = worksheet.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF52401" } };
  worksheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: plan.columns.length } };

  let written = 0;
  const dateColumns = new Set<number>();
  for (const [index, partition] of plan.partitions.entries()) {
    await readPartition(table, plan, partition, (rows) => {
      for (const row of rows) {
        row.forEach((value, column) => {
          if (typeof value === "string" && DAX_DATE.test(value)) dateColumns.add(column);
        });
        worksheet.addRow(row.map(toCell));
      }
      written += rows.length;
      onProgress(`${written}/${plan.rowCount}`);
    });
    onProgress(`${index + 1}/${plan.partitions.length}`);
  }
  for (const column of dateColumns) worksheet.getColumn(column + 1).numFmt = "yyyy\\-mm\\-dd";
  plan.columns.forEach((name, column) => {
    worksheet.getColumn(column + 1).width = Math.min(Math.max(name.length + 2, 12), 40);
  });
  await downloadWorkbook(workbook, `${sheet}_${todayParis()}.xlsx`);
  return written;
}

/** Boutons d'export Excel de Fact_Revenue et Fact_Revenue_Monthly, lus en direct dans Power BI. */
export function PowerBiTableExport({ disabled }: { disabled?: boolean }) {
  const t = useTranslations("shell");
  const [running, setRunning] = useState<TableKey | null>(null);
  const [progress, setProgress] = useState("");

  async function run(table: TableKey, sheet: string) {
    setRunning(table);
    setProgress("");
    try {
      const count = await exportTable(table, sheet, setProgress);
      toast.success(t("data.export.success", { table: sheet, count }));
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setRunning(null);
      setProgress("");
    }
  }

  return (
    <div className="flex flex-wrap gap-3">
      {TABLES.map(({ key, sheet }) => (
        <Button
          key={key}
          variant="secondary"
          disabled={disabled || running !== null}
          onClick={() => run(key, sheet)}
        >
          {running === key ? <Loader2 className="animate-spin" /> : <Download />}
          {running === key
            ? `${t("data.export.pending")}${progress ? ` ${progress}` : ""}`
            : t("data.export.button", { table: sheet })}
        </Button>
      ))}
    </div>
  );
}
