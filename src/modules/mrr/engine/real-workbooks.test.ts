import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { monthRange } from "@/lib/core/dates";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";
import { parseMrrWorkbook } from "../workbook-import";
import { alignActuals, deriveActuals } from "./actuals";
import { buildCodeSeries } from "./codes";
import { contentFromFacts, deriveForecast } from "./forecast-facts";
import { DEFAULT_SCENARIOS, type MrrContent } from "./model";
import { toMrrLines } from "./reconcile";

/**
 * Réconciliation sur les classeurs RÉELS locaux (jamais versionnés : `version forecast/`, ou le dossier de
 * `MRR_REAL_DIR`). Le test est ignoré s'ils sont absents. Un Fact_Revenue SYNTHÉTIQUE est construit à partir
 * du MRR du classeur lui-même (réel ≤ clôture, prévision au-delà) : après alignement / création, les
 * mouvements doivent être EXACTEMENT ceux de la règle DAX appliquée au classeur, sans mouvement parasite.
 */
const dir = resolve(process.env.MRR_REAL_DIR ?? "version forecast");
const files = existsSync(dir)
  ? readdirSync(dir).filter((f) => /\.xlsx$/i.test(f) && !f.startsWith("~$"))
  : [];

function closingFromName(name: string): string | null {
  const m = /Cl[oô]ture du (\d{4})(\d{2})\d{2}/i.exec(name);
  return m ? `${m[1]}-${m[2]}` : null;
}

function movementList(content: MrrContent, scenarioKey: string) {
  const months = monthRange(content.horizon.start, content.horizon.end);
  const lines = toMrrLines(content).filter((l) => l.scenarioId === scenarioKey);
  const out: string[] = [];
  for (const s of buildCodeSeries(lines, months)) {
    months.forEach((month, i) => {
      const type = s.types[i];
      if (type !== "Carry-over" && type !== "No MRR")
        out.push(`${s.key}|${month}|${type}|${s.delta[i].toFixed(2)}`);
    });
  }
  return out.sort();
}

function monthTotals(content: MrrContent, scenarioKey: string) {
  const months = monthRange(content.horizon.start, content.horizon.end);
  const lines = content.lines.filter((l) => l.scenarioKey === scenarioKey);
  return months.map((m) => lines.reduce((acc, l) => acc + Number(l.values[m] ?? 0), 0).toFixed(2));
}

const realRow = (line: MrrContent["lines"][number], month: string, mrr: string): FactRevenueLine => ({
  invoiceId: `${line.projectCode}|${line.client}|${line.product}`,
  invoiceLineId: "1",
  endCustomer: line.client,
  billableCustomer: null,
  shortCode: null,
  longCode: line.projectCode,
  project: line.projectName ?? null,
  revenueCategory: "Licensing",
  revenueSubCategory: line.product,
  vatRate: null,
  invoiceDate: null,
  accrualDate: null,
  periodStartDate: null,
  periodEndDate: null,
  dueDate: null,
  datePaid: null,
  paymentTerms: null,
  paymentStatus: null,
  baseAmountExVat: null,
  amountVat: null,
  amountIncVat: null,
  currency: "EUR",
  dealStatus: null,
  salesStatus: null,
  scenario: "Base case",
  source: "Pennylane",
  period: `${month}-01`,
  transType: "Invoice",
  periodMonth: month,
  mrr,
});

describe.skipIf(files.length === 0)("classeurs réels : Fact_Revenue synthétique issu du classeur", () => {
  for (const file of files) {
    it(`${file} : alignement sans mouvement parasite`, async () => {
      const bytes = readFileSync(join(dir, file));
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const imported = await parseMrrWorkbook(buffer, file, { closing: closingFromName(file) });
      const closing = imported.closingMonth ?? closingFromName(file);
      expect(closing).toBeTruthy();
      const content = imported.content;
      const first = content.scenarios[0].key;
      const fileLines = content.lines.filter((l) => l.scenarioKey === first);

      // Réel synthétique = MRR du classeur jusqu'à la clôture (une ligne Fact_Revenue par mois et par ligne).
      const real: FactRevenueLine[] = [];
      for (const line of fileLines) {
        for (const [month, value] of Object.entries(line.values)) {
          if (month <= (closing as string) && month >= content.horizon.start)
            real.push(realRow(line, month, value));
        }
      }
      const actuals = deriveActuals(real, {
        closingMonth: closing as string,
        fromMonth: content.horizon.start,
      });
      const { content: aligned, report } = alignActuals(content, actuals);
      // 1. Aucun écart de clôture ni de total mensuel réel pour le scénario de référence.
      const before = monthTotals(content, first);
      const after = monthTotals(aligned, first);
      expect(after).toEqual(before);
      // 2. Mouvements identiques à ceux du classeur dérivés par la règle DAX : pas de churn parasite.
      expect(movementList(aligned, first)).toEqual(movementList(content, first));
      // 3. Rien de non rapproché au niveau code (les lignes de même identité sont cumulées).
      const codeBoundary = (report.boundary ?? []).filter((b) => b.scenario === first);
      expect(codeBoundary).toEqual([]);
      console.log(
        `${file} : ${report.matchedLines} lignes rapprochées, ${report.unmatchedLines} cumulées (identité en double), ${report.addedLines} ajoutée(s)`,
      );
    });

    it(`${file} : création depuis Power BI (réel + prévision issus du classeur) = mouvements du classeur`, async () => {
      const bytes = readFileSync(join(dir, file));
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const imported = await parseMrrWorkbook(buffer, file, { closing: closingFromName(file) });
      const closing = (imported.closingMonth ?? closingFromName(file)) as string;
      const content = imported.content;
      const first = content.scenarios[0].key;
      const fileLines = content.lines.filter((l) => l.scenarioKey === first);
      const real: FactRevenueLine[] = [];
      const forecast: FactForecastLine[] = [];
      for (const line of fileLines) {
        for (const [month, value] of Object.entries(line.values)) {
          if (month < content.horizon.start || month > content.horizon.end) continue;
          if (month <= closing) real.push(realRow(line, month, value));
          else {
            forecast.push({
              source: "Forecast",
              transType: "Forecast",
              scenario: "Base case",
              period: `${month}-01`,
              periodMonth: month,
              endCustomer: line.client,
              billableCustomer: null,
              shortCode: null,
              longCode: line.projectCode,
              project: line.projectName ?? null,
              revenueCategory: "Licensing",
              revenueSubCategory: line.product,
              dealStatus: null,
              salesStatus: null,
              mrr: value,
              baseAmountExVat: null,
              invoiceDate: null,
              periodStartDate: null,
              periodEndDate: null,
            });
          }
        }
      }
      const actuals = deriveActuals(real, { closingMonth: closing, fromMonth: content.horizon.start });
      const derivation = deriveForecast(forecast, { closingMonth: closing, horizon: content.horizon });
      const built = contentFromFacts(actuals, derivation, DEFAULT_SCENARIOS, content.horizon).content;
      // Le scénario de la prévision est « Base case » → BC.
      const key = built.scenarios.find((s) => s.code === "BC")?.key;
      expect(key).toBeTruthy();
      expect(monthTotals(built, key as string)).toEqual(monthTotals(content, first));
      expect(movementList(built, key as string)).toEqual(movementList(content, first));
    });
  }
});
