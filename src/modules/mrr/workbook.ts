import { addMonths, lastDay } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import {
  cellValue,
  missingFormulaCache,
  newWorkbook,
  readWorkbook,
  type Workbook,
} from "@/lib/excel/workbook";
import { readMrrFile } from "@/modules/billing/engine/reader/read-mrr";
import type { ContentLine, MrrContent, VersionData } from "./engine/model";
import { computeScenario, fiscalYears, yearKpis } from "./engine/scenario";
import { normalizeFrequency, normalizePeriod, parseAmount, vatString } from "./engine/schema";

const aliases: Record<string, string[]> = {
  client: ["client", "customer", "end customer"],
  project: ["projet code", "project code", "long code"],
  product: ["produit", "product", "revenue sub category", "revenue subcategory"],
  frequency: ["frequence", "frequency", "billing frequency"],
  month: ["mois", "month", "period"],
  amount: ["mrr", "mrr euro", "mrr eur"],
  vat: ["tva", "tva pourcent", "vat percent"],
};
const label = (v: unknown) =>
  norm(String(v ?? ""))
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Les cellules de saisie sont lues, les formules restent dans le classeur source. */
export async function importMrr(file: File, closing: string): Promise<MrrContent> {
  const buffer = await file.arrayBuffer();
  const book = await readWorkbook(buffer);
  const content: MrrContent = { horizon: { start: closing, end: closing }, scenarios: [], lines: [], ps: [] };
  const months: string[] = [];
  for (const sheet of book.worksheets) {
    let header = 0;
    let columns: Record<string, number> = {};
    for (let r = 1; r <= Math.min(sheet.rowCount, 12); r++) {
      const found: Record<string, number> = {};
      sheet.getRow(r).eachCell((cell, col) => {
        const key = Object.keys(aliases).find((k) => aliases[k].includes(label(cellValue(cell))));
        if (key) found[key] = col;
      });
      if (["client", "project", "product", "frequency", "month", "amount"].every((k) => found[k])) {
        header = r;
        columns = found;
        break;
      }
    }
    if (!header) continue;
    const rawCode = String(cellValue(sheet.getCell("D2")) ?? sheet.name);
    const code = /board|^bc$/i.test(rawCode) ? "BC" : /sales|^sf$/i.test(rawCode) ? "SF" : rawCode;
    content.scenarios.push({ key: code, code, label: String(cellValue(sheet.getCell("B2")) ?? sheet.name) });
    const grouped = new Map<string, ContentLine>();
    for (let r = header + 1; r <= sheet.rowCount; r++) {
      const get = (key: string) => (columns[key] ? cellValue(sheet.getCell(r, columns[key])) : null);
      if (!get("client") && !get("project") && !get("month")) continue;
      if (missingFormulaCache(sheet.getCell(r, columns.amount)))
        throw new Error(
          `${sheet.name}, ligne ${r} : formule sans résultat. Recalculez le fichier dans Excel.`,
        );
      const client = String(get("client") ?? "").trim();
      const projectCode = String(get("project") ?? "").trim();
      const product = String(get("product") ?? "").trim();
      if (!client || !projectCode || !product)
        throw new Error(`${sheet.name}, ligne ${r} : identité incomplète.`);
      const month = normalizePeriod(get("month"));
      const amount = parseAmount(get("amount"));
      if (amount === null) throw new Error(`${sheet.name}, ligne ${r} : montant manquant.`);
      months.push(month);
      if (projectCode.toUpperCase().startsWith("PS")) {
        content.ps.push({
          scenarioKey: code,
          client,
          projectCode,
          product,
          month,
          amount: amount.toFixed(2),
          vatPercent: vatString(get("vat")),
          source: "import",
          sourceSheet: sheet.name,
          sourceCell: `${r}`,
        });
        continue;
      }
      const key = JSON.stringify([client, projectCode, product]);
      const frequency = normalizeFrequency(get("frequency"));
      if (!frequency) throw new Error(`${sheet.name}, ligne ${r} : fréquence manquante.`);
      const line: ContentLine = grouped.get(key) ?? {
        scenarioKey: code,
        client,
        projectCode,
        product,
        frequency,
        vatPercent: vatString(get("vat")),
        origin: "import",
        values: {},
      };
      if (month in line.values)
        throw new Error(`${sheet.name}, ligne ${r} : doublon client / projet / produit / mois.`);
      line.values[month] = amount.toFixed(2);
      grouped.set(key, line);
    }
    content.lines.push(...grouped.values());
  }
  if (!content.scenarios.length) {
    const { source } = await readMrrFile(buffer, file.name, { closing });
    const errors = source.errors.filter((e) => e.blocking);
    if (errors.length)
      throw new Error(
        errors
          .slice(0, 6)
          .map((e) => e.message)
          .join("\n"),
      );
    content.scenarios = source.metadata.scenarios.map((code) => ({
      key: code,
      code,
      label: source.metadata.scenarioLabels[code] ?? code,
    }));
    const grouped = new Map<string, ContentLine>();
    for (const row of source.records) {
      if (row.sourceBlock !== "Closing" && row.sourceBlock !== "Professional Services") continue;
      const month = row.period.slice(0, 7);
      months.push(month);
      if (row.sourceBlock === "Professional Services") {
        content.ps.push({
          scenarioKey: row.scenario,
          client: row.endCustomer,
          projectCode: row.projectCode,
          product: row.revenueSubcategory,
          month,
          amount: row.amount,
          vatPercent: vatString(row.mrrVatPercent),
          source: "import",
          sourceSheet: row.sourceSheet,
          sourceCell: row.sourceCell,
        });
        continue;
      }
      const key = JSON.stringify([row.scenario, row.endCustomer, row.projectCode, row.revenueSubcategory]);
      const frequency = normalizeFrequency(row.billingMode);
      if (!frequency) throw new Error(`Fréquence manquante : ${row.endCustomer} / ${row.projectCode}`);
      const line: ContentLine = grouped.get(key) ?? {
        scenarioKey: row.scenario,
        client: row.endCustomer,
        projectCode: row.projectCode ?? "",
        product: row.revenueSubcategory ?? "",
        frequency,
        vatPercent: vatString(row.mrrVatPercent),
        origin: "import",
        values: {},
      };
      if (month in line.values)
        throw new Error(`Doublon MRR : ${row.endCustomer} / ${row.projectCode} / ${month}`);
      line.values[month] = row.amount;
      grouped.set(key, line);
    }
    content.lines = [...grouped.values()];
  }
  const psSheet = book.getWorksheet("Professional Services");
  if (psSheet)
    for (let r = 2; r <= psSheet.rowCount; r++) {
      const values = Array.from({ length: 7 }, (_, c) => cellValue(psSheet.getCell(r, c + 1)));
      if (!values[0]) continue;
      const month = normalizePeriod(values[4]);
      months.push(month);
      content.ps.push({
        scenarioKey: String(values[0]),
        client: String(values[1]),
        projectCode: String(values[2]),
        product: String(values[3]),
        month,
        amount: new D(String(values[5])).toFixed(2),
        vatPercent: vatString(values[6]),
        source: "import",
        sourceSheet: psSheet.name,
        sourceCell: `F${r}`,
      });
    }
  if (!months.length) throw new Error("Aucune ligne MRR ou Professional Services reconnue.");
  months.sort();
  content.horizon = {
    start: months[0] < closing ? months[0] : addMonths(closing, -1),
    end:
      months[months.length - 1] > closing
        ? months[months.length - 1]
        : `${Number(closing.slice(0, 4)) + 1}-12`,
  };
  return content;
}

/** Formules G:P compatibles avec le classeur historique Input 3.0. */
export async function exportMrr(data: VersionData): Promise<Workbook> {
  const book = await newWorkbook();
  book.calcProperties.fullCalcOnLoad = true;
  const summary = book.addWorksheet("Summary");
  summary.addRow(["MRR Input 3.0", `v${data.version.number}`, data.version.status, data.closingMonth]);
  summary.addRow([
    "Scénario",
    "Année",
    "MRR fin d'année",
    "New",
    "Upsell",
    "Downsell",
    "Churn",
    "Revenue",
    "Licensing",
    "Professional Services",
  ]);
  for (const [index, scenario] of data.scenarios.entries()) {
    const lines = data.lines.filter((l) => l.scenarioId === scenario.id);
    const computed = computeScenario(lines, data.horizon, data.closingMonth, scenario.code);
    const sheet = book.addWorksheet(
      `S${index + 1} ${scenario.label}`.replace(/[\\/*?:[\]]/g, " ").slice(0, 31),
    );
    sheet.addRow(["MRR Input 3.0"]);
    sheet.addRow(["Scénario", scenario.label, "Code", scenario.code]);
    sheet.addRow(["Statut", data.version.status]);
    sheet.addRow([
      "Client",
      "Projet (code)",
      "Produit",
      "Fréquence",
      "Mois",
      "MRR (€)",
      "MRR précédent",
      "Carry-over",
      "New",
      "Upsell",
      "Downsell",
      "Churn",
      "Écart pont",
      "Écart identité",
      "Doublon",
      "Statut",
      "TVA (%)",
    ]);
    for (const line of lines)
      for (const row of computed.lineRows.get(line.id) ?? [])
        sheet.addRow([
          line.client,
          line.projectCode,
          line.product,
          line.frequency,
          new Date(`${lastDay(row.period)}T00:00:00Z`),
          Number(row.mrr),
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          line.vatPercent === null ? null : Number(line.vatPercent),
        ]);
    const end = Math.max(sheet.rowCount, 5);
    for (let r = 5; r <= sheet.rowCount; r++) {
      const criteria = `$A$5:$A$${end},A${r},$B$5:$B$${end},B${r},$C$5:$C$${end},C${r}`;
      const formulas = [
        `IF(COUNTIFS(${criteria},$E$5:$E$${end},EOMONTH(E${r},-1))=0,F${r},SUMIFS($F$5:$F$${end},${criteria},$E$5:$E$${end},EOMONTH(E${r},-1)))`,
        `IF(AND(G${r}>0,F${r}>0),MIN(F${r},G${r}),0)`,
        `IF(AND(G${r}=0,F${r}>0),F${r},0)`,
        `IF(AND(G${r}>0,F${r}>G${r}),F${r}-G${r},0)`,
        `IF(AND(G${r}>0,F${r}>0,F${r}<G${r}),F${r}-G${r},0)`,
        `IF(AND(G${r}>0,F${r}=0),-G${r},0)`,
        `ROUND(G${r}+I${r}+J${r}+K${r}+L${r}-F${r},2)`,
        `ROUND(H${r}+I${r}+J${r}-F${r},2)`,
        `IF(COUNTIFS(${criteria},$E$5:$E$${end},E${r})>1,"Doublon","")`,
        `IF(AND(M${r}=0,N${r}=0,O${r}=""),"OK","ERREUR")`,
      ];
      const line = lines[Math.floor((r - 5) / computed.months.length)];
      const calculated = computed.lineRows.get(line.id)?.[(r - 5) % computed.months.length];
      const results = calculated
        ? [
            Number(calculated.previousMrr),
            Number(calculated.carryOver),
            Number(calculated.newMrr),
            Number(calculated.upsell),
            Number(calculated.downsell),
            Number(calculated.churn),
            0,
            0,
            "",
            "OK",
          ]
        : [];
      formulas.forEach((formula, c) => {
        sheet.getCell(r, c + 7).value = { formula, result: results[c] };
      });
    }
    sheet.getColumn(5).numFmt = "mmm yyyy";
    for (let c = 6; c <= 14; c++) sheet.getColumn(c).numFmt = "#,##0.00";
    sheet.views = [{ state: "frozen", xSplit: 3, ySplit: 4 }];
    sheet.autoFilter = `A4:Q${Math.max(4, sheet.rowCount)}`;
    for (const year of fiscalYears(data.horizon)) {
      const k = yearKpis(
        computed,
        data.ps.filter((p) => p.scenarioId === scenario.id),
        year,
      );
      summary.addRow([
        scenario.code,
        year,
        Number(k.endMrr),
        Number(k.newMrr.total),
        Number(k.upsell.total),
        Number(k.downsell.total),
        Number(k.churn.total),
        Number(k.revenue.total.total),
        Number(k.revenue.licensing.total),
        Number(k.revenue.ps.total),
      ]);
    }
  }
  const ps = book.addWorksheet("Professional Services");
  ps.addRow(["Scénario", "Client", "Projet", "Produit", "Mois", "Montant HT", "TVA (%)"]);
  for (const row of data.ps)
    ps.addRow([
      data.scenarios.find((s) => s.id === row.scenarioId)?.code,
      row.client,
      row.projectCode,
      row.product,
      row.month,
      Number(row.amount),
      row.vatPercent === null ? null : Number(row.vatPercent),
    ]);
  for (const sheet of book.worksheets) {
    sheet.columns.forEach((c) => {
      c.width = 22;
    });
    sheet.getRow(sheet.name.startsWith("S") && sheet.name !== "Summary" ? 4 : 1).font = {
      bold: true,
      color: { argb: "FFCA5F26" },
    };
  }
  return book;
}
