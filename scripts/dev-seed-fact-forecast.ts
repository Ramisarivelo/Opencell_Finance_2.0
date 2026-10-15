/**
 * DÉVELOPPEMENT UNIQUEMENT : charge des lignes PRÉVISIONNELLES SYNTHÉTIQUES de Fact_Revenue (aucune donnée
 * réelle) dans la base locale PGlite (`.pglite/`), pour tester « Nouveau MRR → À partir de Power BI »
 * sans accès Power BI. À lancer après `dev-seed-fact-revenue.ts` (mêmes codes projets).
 *
 *   pnpm exec tsx --conditions react-server scripts/dev-seed-fact-forecast.ts
 *
 * Arrêter `pnpm dev` avant : PGlite n'accepte qu'un processus à la fois. Refuse de s'exécuter si
 * `DATABASE_URL` est défini.
 */
import { monthRange } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import { storeFactForecastSnapshot } from "@/lib/integrations/powerbi/fact-forecast";
import type { FactForecastLine } from "@/lib/integrations/powerbi/fact-forecast-parse";

if (process.env.DATABASE_URL) {
  console.error("DATABASE_URL est défini : ce script de développement ne touche que la base locale.");
  process.exit(1);
}

function row(overrides: Partial<FactForecastLine>): FactForecastLine {
  return {
    source: "Forecast",
    transType: "Forecast",
    scenario: "Base case",
    period: null,
    periodMonth: null,
    endCustomer: "Acme Énergie",
    billableCustomer: null,
    shortCode: null,
    longCode: "SU-ACME-01",
    project: "Plateforme",
    revenueCategory: "Licensing",
    revenueSubCategory: "License Enterprise",
    dealStatus: null,
    salesStatus: null,
    mrr: null,
    baseAmountExVat: null,
    invoiceDate: null,
    periodStartDate: null,
    periodEndDate: null,
    ...overrides,
  };
}

const lines: FactForecastLine[] = [];
for (const month of monthRange("2026-10", "2027-12")) {
  const bc = month >= "2027-03" ? "27000.00" : "24000.00";
  lines.push(row({ scenario: "Base case", period: `${month}-01`, periodMonth: month, mrr: bc }));
  lines.push(row({ scenario: "Sales case", period: `${month}-01`, periodMonth: month, mrr: "26000.00" }));
  // Nouveau produit sur un code déjà actif, à partir de 2027-01 (période au format mm/aaaa).
  if (month >= "2027-01") {
    lines.push(
      row({
        scenario: "Base case",
        period: month.replace("-", "/").split("/").reverse().join("/"),
        periodMonth: month,
        revenueSubCategory: "Option Analytics",
        mrr: "1800.00",
      }),
    );
  }
  // Nouveau code créé en 2027 (seulement dans le modèle).
  if (month >= "2027-04") {
    lines.push(
      row({
        scenario: "Base case",
        longCode: "SU-NEW-2027",
        endCustomer: "Nouveau Client",
        project: "Déploiement",
        revenueSubCategory: "SaaS Hosting",
        period: `${month}-01`,
        periodMonth: month,
        mrr: "5000.00",
      }),
    );
  }
}
lines.push(
  row({
    scenario: "Base case",
    transType: "Accrual",
    source: "Accrual",
    revenueCategory: "Hardware",
    revenueSubCategory: "Box",
    baseAmountExVat: "99.00",
    periodMonth: "2026-11",
  }),
);

async function main() {
  const db = await getDb();
  const snapshot = await storeFactForecastSnapshot(db, {
    datasetId: "synthetique",
    actor: "dev@example.test",
    lines,
    hasMrrColumn: true,
    discovery: [
      { source: "Pennylane", transType: "Invoice", scenario: "Base case", rows: 120, real: true },
      { source: "Forecast", transType: "Forecast", scenario: "Base case", rows: lines.length, real: false },
      { source: "Forecast", transType: "Forecast", scenario: "Sales case", rows: 15, real: false },
    ],
    warnings: [],
  });
  console.log(`${snapshot.rowCount} ligne(s) prévisionnelle(s) synthétique(s) chargée(s).`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
