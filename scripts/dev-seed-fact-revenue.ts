/**
 * DÉVELOPPEMENT UNIQUEMENT : charge un Fact_Revenue SYNTHÉTIQUE (aucune donnée réelle) dans la base
 * locale PGlite (`.pglite/`) pour tester le module « Créer / gérer mon MRR » sans Power BI.
 *
 *   pnpm exec tsx --conditions react-server scripts/dev-seed-fact-revenue.ts
 *
 * Arrêter `pnpm dev` avant : PGlite n'accepte qu'un processus à la fois. Refuse de s'exécuter
 * si `DATABASE_URL` est défini (Neon / production).
 */
import type { FactRevenueLine } from "@/lib/contracts/fact-revenue";
import { addMonths, lastDay, monthRange } from "@/lib/core/dates";
import { getDb } from "@/lib/db";
import {
  dedupeRealRows,
  rawCellStats,
  storeFactRevenueSnapshot,
} from "@/lib/integrations/powerbi/fact-revenue";
import { periodRowsOf } from "@/modules/mrr/engine/fact-fixtures";

if (process.env.DATABASE_URL) {
  console.error("DATABASE_URL est défini : ce script de développement ne touche que la base locale.");
  process.exit(1);
}

type Spec = {
  client: string;
  code: string;
  project: string;
  product: string;
  amount: (month: string) => number;
  start: string;
  end?: string;
  /** Mois couverts par une facture (1 mensuel, 3 trimestriel, 12 annuel). */
  cover?: number;
};

const FIRST = "2025-12";
const LAST = "2026-09";

const licensing: Spec[] = [
  {
    client: "Acme Énergie",
    code: "SU-ACME-01",
    project: "Plateforme",
    product: "License Enterprise",
    start: FIRST,
    amount: (m) => (m >= "2026-04" ? 24000 : 21000),
  },
  {
    client: "Acme Énergie",
    code: "SU-ACME-01",
    project: "Plateforme",
    product: "SaaS Hosting",
    start: FIRST,
    amount: () => 9500,
  },
  {
    client: "Acme Énergie",
    code: "SU-ACME-02",
    project: "Portail B2B",
    product: "Advanced Support",
    start: FIRST,
    amount: (m) => (m >= "2026-07" ? 3500 : 4200),
  },
  {
    client: "Globex Télécom",
    code: "SU-GLO-01",
    project: "Réseau Fibre",
    product: "License Enterprise",
    start: FIRST,
    cover: 3,
    amount: () => 36000,
  },
  {
    client: "Globex Télécom",
    code: "SU-GLO-01",
    project: "Réseau Fibre",
    product: "SaaS Hosting",
    start: FIRST,
    end: "2026-05",
    amount: () => 8000,
  },
  {
    client: "Initech Banque",
    code: "SU-INI-01",
    project: "Core Banking",
    product: "License Enterprise",
    start: FIRST,
    cover: 12,
    amount: () => 96000,
  },
  {
    client: "Umbrella Santé",
    code: "SU-UMB-01",
    project: "Dossier Patient",
    product: "License AI",
    start: "2026-03",
    amount: () => 5500,
  },
  {
    client: "Hooli Média",
    code: "SU-HOO-01",
    project: "Streaming",
    product: "License Enterprise",
    start: FIRST,
    amount: () => 14000,
  },
  {
    client: "Stark Mobilité",
    code: "SU-STA-01",
    project: "Flotte Connectée",
    product: "SaaS Hosting",
    start: "2026-06",
    amount: () => 6200,
  },
  {
    client: "Wayne Logistique",
    code: "SU-WAY-01",
    project: "Entrepôt",
    product: "Extended Support",
    start: FIRST,
    amount: () => 3100,
  },
  {
    client: "Cyberdyne Industrie",
    code: "SU-CYB-01",
    project: "Usine 4.0",
    product: "License Enterprise",
    start: FIRST,
    amount: () => 18500,
  },
];

const services = [
  {
    client: "Acme Énergie",
    code: "PS-ACME-01",
    project: "Migration",
    product: "Expertise Services",
    month: "2026-02",
    amount: 12000,
  },
  {
    client: "Acme Énergie",
    code: "PS-ACME-01",
    project: "Migration",
    product: "Expertise Services",
    month: "2026-06",
    amount: 8000,
  },
  {
    client: "Initech Banque",
    code: "PS-INI-01",
    project: "Audit",
    product: "Time & Materials Integration Services",
    month: "2026-04",
    amount: 15000,
  },
  {
    client: "Hooli Média",
    code: "PS-HOO-01",
    project: "Formation",
    product: "Training Services",
    month: "2026-08",
    amount: 4500,
  },
];

function line(over: Partial<FactRevenueLine> & Pick<FactRevenueLine, "invoiceId">): FactRevenueLine {
  return {
    invoiceLineId: "1",
    endCustomer: null,
    billableCustomer: null,
    shortCode: null,
    longCode: null,
    project: null,
    revenueCategory: "Licensing",
    revenueSubCategory: null,
    vatRate: "0.2",
    invoiceDate: null,
    accrualDate: null,
    periodStartDate: null,
    periodEndDate: null,
    dueDate: null,
    datePaid: null,
    paymentTerms: "30 jours",
    paymentStatus: null,
    baseAmountExVat: null,
    amountVat: null,
    amountIncVat: null,
    currency: "EUR",
    dealStatus: null,
    salesStatus: null,
    scenario: null,
    source: "Pennylane",
    transType: "Invoice",
    period: null,
    ...over,
  };
}

const lines: FactRevenueLine[] = [];
for (const spec of licensing) {
  const cover = spec.cover ?? 1;
  const months = monthRange(spec.start, spec.end && spec.end < LAST ? spec.end : LAST);
  months.forEach((month, index) => {
    if (index % cover !== 0 && cover !== 12) return;
    if (cover === 12 && index !== 0) return;
    const amount = spec.amount(month) * (cover === 1 ? 1 : 1);
    const until = addMonths(month, cover - 1);
    lines.push(
      line({
        invoiceId: `SYN-${spec.code}-${spec.product.replace(/\W+/g, "")}-${month}`,
        endCustomer: spec.client,
        billableCustomer: `${spec.client} SAS`,
        shortCode: spec.code.slice(3, 7),
        longCode: spec.code,
        project: spec.project,
        revenueCategory: "Licensing",
        revenueSubCategory: spec.product,
        invoiceDate: `${month}-05`,
        periodStartDate: `${month}-01`,
        periodEndDate: lastDay(until),
        dueDate: `${addMonths(month, 1)}-05`,
        baseAmountExVat: amount.toFixed(2),
      }),
    );
  });
}
for (const ps of services) {
  lines.push(
    line({
      invoiceId: `SYN-${ps.code}-${ps.month}`,
      endCustomer: ps.client,
      billableCustomer: `${ps.client} SAS`,
      shortCode: ps.code.slice(3, 7),
      longCode: ps.code,
      project: ps.project,
      revenueCategory: "Professional Services",
      revenueSubCategory: ps.product,
      invoiceDate: `${ps.month}-20`,
      periodStartDate: `${ps.month}-01`,
      periodEndDate: lastDay(ps.month),
      baseAmountExVat: ps.amount.toFixed(2),
    }),
  );
}

async function main() {
  const db = await getDb();
  // Lignes par période avec leur MRR mensuel, dupliquées par scénario comme le fait le modèle réel :
  // l'extraction les dédoublonne (une fois par ligne de facture et par mois) et conserve les statistiques brutes.
  const rows = periodRowsOf(lines).flatMap((row) => [
    { ...row, scenario: "Base case" },
    { ...row, scenario: "Sales case" },
  ]);
  const stats = {
    rawCells: rawCellStats(rows),
    emptyMrr: 0,
    unreadableMrr: 0,
    unreadablePeriod: 0,
    collapsed: 0,
  };
  const deduped = dedupeRealRows(rows);
  stats.collapsed = deduped.collapsed;
  const snapshot = await storeFactRevenueSnapshot(db, {
    datasetId: "dev-synthetic",
    lines: deduped.lines,
    actor: "dev-seed@example.test",
    hasMrrColumn: true,
    hasRevenueMtdColumn: true,
    stats,
  });
  console.log(
    `Fact_Revenue synthétique chargé : ${deduped.lines.length} lignes par période (${deduped.collapsed} doublons de scénario écartés, snapshot ${snapshot.id}).`,
  );
  process.exit(0);
}
main();
