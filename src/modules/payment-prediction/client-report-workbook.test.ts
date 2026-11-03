import { expect, it } from "vitest";
import { readWorkbook } from "@/lib/excel/workbook";
import type { ClientEstimateRow } from "./client-report";
import { buildClientReportWorkbook } from "./export/client-report-workbook";

const rows: ClientEstimateRow[] = [
  {
    clientId: "acme",
    clientLabel: "ACME SA",
    category: "Software",
    delayDays: 20,
    lowerDays: 10,
    upperDays: 30,
    method: "CATEGORY_MEDIAN",
    paymentCount: 2,
    reason: "Repli catégorie.",
    eventCount: 3,
  },
  {
    clientId: "beta",
    clientLabel: "Beta & Fils",
    category: null,
    delayDays: 45,
    lowerDays: 35,
    upperDays: 55,
    method: "GLOBAL_MEDIAN",
    paymentCount: 0,
    reason: null,
    eventCount: 1,
  },
];
const labels = {
  sheetName: "Délais",
  empty: "—",
  columns: {
    client: "Client",
    category: "Catégorie",
    delay: "Délai (j)",
    lower: "P25 (j)",
    upper: "P75 (j)",
    method: "Méthode",
    payments: "Paiements",
    reason: "Motif du repli",
  },
  methods: {
    CLIENT_MEDIAN: "Médiane client",
    COX: "Cox",
    CATEGORY_MEDIAN: "Médiane catégorie",
    GLOBAL_MEDIAN: "Médiane globale",
  },
};

it("exports the same ordered client rows and visible columns", async () => {
  const workbook = await buildClientReportWorkbook(rows, labels);
  const bytes = await workbook.xlsx.writeBuffer();
  const reopened = await readWorkbook(bytes as ArrayBuffer);
  const sheet = reopened.getWorksheet("Délais");
  expect(sheet).toBeDefined();
  expect(sheet?.rowCount).toBe(3);
  expect(sheet?.getRow(1).values).toEqual([
    undefined,
    "Client",
    "Catégorie",
    "Délai (j)",
    "P25 (j)",
    "P75 (j)",
    "Méthode",
    "Paiements",
    "Motif du repli",
  ]);
  expect(sheet?.getRow(2).values).toEqual([
    undefined,
    "ACME SA",
    "Software",
    20,
    10,
    30,
    "Médiane catégorie",
    2,
    "Repli catégorie.",
  ]);
  expect(sheet?.getRow(3).values).toEqual([
    undefined,
    "Beta & Fils",
    "—",
    45,
    35,
    55,
    "Médiane globale",
    0,
    "—",
  ]);
});
