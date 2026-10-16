/**
 * DÉVELOPPEMENT UNIQUEMENT : charge des lignes PRÉVISIONNELLES SYNTHÉTIQUES de Fact_Revenue (aucune donnée
 * réelle) dans la base locale PGlite (`.pglite/`), pour tester « Nouveau MRR → À partir de Power BI »
 * sans accès Power BI. À lancer APRÈS `dev-seed-fact-revenue.ts` : la prévision prolonge les MRR réels du
 * dernier mois réel (une ligne par identité × mois × scénario, colonne MRR), avec quelques évolutions
 * (hausse, nouveau produit, nouveau code, arrêt en décembre 2026).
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
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";

if (process.env.DATABASE_URL) {
  console.error("DATABASE_URL est défini : ce script de développement ne touche que la base locale.");
  process.exit(1);
}

const LAST_REAL = "2026-09";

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

async function main() {
  const db = await getDb();
  const facts = await loadFactRevenueRows(db);
  if (!facts.snapshot) throw new Error("Lancer d'abord dev-seed-fact-revenue.ts.");
  // MRR du dernier mois réel par identité.
  const base = new Map<string, FactForecastLine & { amount: number }>();
  for (const l of facts.lines) {
    if (l.periodMonth !== LAST_REAL || !l.mrr || Number(l.mrr) === 0) continue;
    const key = [l.endCustomer, l.longCode, l.revenueSubCategory].join("|");
    const prev = base.get(key);
    base.set(key, {
      ...(prev ??
        row({
          endCustomer: l.endCustomer,
          longCode: l.longCode,
          project: l.project,
          revenueSubCategory: l.revenueSubCategory,
        })),
      amount: (prev?.amount ?? 0) + Number(l.mrr),
    });
  }
  const lines: FactForecastLine[] = [];
  const push = (scenario: string, month: string, over: Partial<FactForecastLine>, mrr: number) =>
    lines.push(row({ scenario, period: `${month}-01`, periodMonth: month, mrr: mrr.toFixed(2), ...over }));
  for (const month of monthRange("2026-10", "2027-12")) {
    for (const scenario of ["Base case", "Sales case"]) {
      for (const identity of base.values()) {
        const { amount, endCustomer, longCode, project, revenueSubCategory } = identity;
        // Arrêt d'un code en décembre 2026 (il n'y a simplement plus de ligne ensuite).
        if (longCode === "SU-HOO-01" && month > "2026-12") continue;
        // Hausse d'un produit à partir de mars 2027 (base case seulement).
        const factor =
          identity.longCode === "SU-ACME-01" &&
          identity.revenueSubCategory === "License Enterprise" &&
          month >= "2027-03" &&
          scenario === "Base case"
            ? 1.125
            : 1;
        push(scenario, month, { endCustomer, longCode, project, revenueSubCategory }, amount * factor);
      }
    }
    // Nouveau produit sur un code déjà actif, à partir de 2027-01.
    if (month >= "2027-01") {
      push("Base case", month, { revenueSubCategory: "Option Analytics" }, 1800);
    }
    // Nouveau code créé en 2027 (seulement dans le modèle).
    if (month >= "2027-04") {
      push(
        "Base case",
        month,
        {
          longCode: "SU-NEW-2027",
          endCustomer: "Nouveau Client",
          project: "Déploiement",
          revenueSubCategory: "SaaS Hosting",
        },
        5000,
      );
    }
  }
  // Accrual non MRR : sans MRR, ne doit rien changer.
  lines.push(
    row({
      source: "Accrual",
      transType: "Accrual",
      revenueCategory: "Hardware",
      revenueSubCategory: "Box",
      baseAmountExVat: "99.00",
      periodMonth: "2026-11",
    }),
  );
  const snapshot = await storeFactForecastSnapshot(db, {
    datasetId: "synthetique",
    actor: "dev@example.test",
    lines,
    hasMrrColumn: true,
    hasRevenueMtdColumn: true,
    discovery: [
      {
        source: "Pennylane",
        transType: "Invoice",
        scenario: "Base case",
        rows: facts.lines.length,
        real: true,
      },
      { source: "Forecast", transType: "Forecast", scenario: "Base case", rows: lines.length, real: false },
      { source: "Accrual", transType: "Accrual", scenario: "Base case", rows: 1, real: false },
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
