/**
 * Diagnostic LECTURE SEULE du vrai `Fact_Revenue` Power BI : compare, mois par mois, le MRR total par
 * scénario / source / TransType avec ce que l'application charge. Ne lit ni n'écrit la base Neon.
 *
 * Identifiants : variables TENANT_ID, CLIENT_ID, CLIENT_SECRET (et POWERBI_WORKSPACE_ID /
 * POWERBI_DATASET_ID si besoin) lues dans `.env.local` (gitignoré) ou l'environnement.
 *
 *   pnpm diagnose:fact-revenue            # synthèse affichée + fichier diagnostic-fact-revenue.json
 *   pnpm diagnose:fact-revenue OVH        # + détail MRR par Period pour les codes contenant « OVH »
 *
 * Aucun secret n'est affiché ni écrit. Le fichier JSON ne contient que des agrégats (et le détail du
 * code demandé) : il peut être partagé pour analyse.
 */
import { existsSync, writeFileSync } from "node:fs";
import { executeDax, requirePowerBiConfig } from "@/lib/integrations/powerbi/client";

const T = "'Fact_Revenue'";
const MRR = `IFERROR(VALUE(${T}[MRR]), 0)`;

async function main() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const config = requirePowerBiConfig();
  const out: Record<string, unknown> = { generatedAt: new Date().toISOString() };

  const sample = await executeDax(config, `EVALUATE TOPN(1, ${T})`);
  out.columns = Object.keys(sample[0] ?? {});
  console.log(
    `Colonnes de Fact_Revenue (${(out.columns as string[]).length}) :`,
    (out.columns as string[]).join(", "),
  );

  const byDims = await executeDax(
    config,
    `EVALUATE SUMMARIZECOLUMNS(${T}[Scenario], ${T}[Source], ${T}[TransType], ${T}[Period],
       "rows", COUNTROWS(${T}), "mrr", SUMX(${T}, ${MRR}))`,
  );
  out.scenarioSourcePeriod = byDims;
  const periods = [...new Set(byDims.map((r) => String(r.Period ?? "")))].sort();
  console.log(
    `\nValeurs de Period (échantillon) : ${periods.slice(0, 3).join(" | ")} … ${periods.slice(-3).join(" | ")}`,
  );
  for (const dim of ["Scenario", "Source", "TransType"] as const) {
    const counts = new Map<string, number>();
    for (const r of byDims)
      counts.set(
        String(r[dim] ?? "(vide)"),
        (counts.get(String(r[dim] ?? "(vide)")) ?? 0) + Number(r.rows ?? 0),
      );
    console.log(`${dim} : ${[...counts].map(([k, v]) => `${k} (${v})`).join(", ")}`);
  }

  console.log("\nMRR total par Scenario × Source × Period (2026-06 → 2026-12) :");
  const wanted = byDims
    .filter((r) =>
      /^2026-(0[6-9]|1[0-2])|^(0[6-9]|1[0-2])[/-]2026|2026(0[6-9]|1[0-2])$/.test(String(r.Period ?? "")),
    )
    .sort((a, b) =>
      `${a.Scenario}|${a.Source}|${a.Period}`.localeCompare(`${b.Scenario}|${b.Source}|${b.Period}`),
    );
  for (const r of wanted) {
    console.log(
      `  ${String(r.Scenario ?? "(vide)").padEnd(14)} ${String(r.Source ?? "(vide)").padEnd(12)} ${String(r.TransType ?? "").padEnd(10)} ${String(r.Period).padEnd(10)} lignes ${String(r.rows).padStart(6)}  MRR ${Number(r.mrr).toFixed(0).padStart(10)}`,
    );
  }

  const code = process.argv[2];
  if (code) {
    const needle = code.replaceAll('"', "");
    const detail = await executeDax(
      config,
      `EVALUATE SUMMARIZECOLUMNS(${T}[Long code], ${T}[Scenario], ${T}[Source], ${T}[Period], ${T}[Revenue sub-category],
         FILTER(ALL(${T}[Long code]), SEARCH("${needle}", ${T}[Long code], 1, 0) > 0),
         "mrr", SUMX(${T}, ${MRR}))`,
    );
    out.codeDetail = { search: code, rows: detail };
    console.log(`\nDétail « ${code} » : ${detail.length} ligne(s) agrégée(s) (voir le fichier JSON).`);
  }

  writeFileSync("diagnostic-fact-revenue.json", JSON.stringify(out, null, 1));
  console.log("\nFichier écrit : diagnostic-fact-revenue.json");
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error("Échec :", (error as Error).message);
    process.exit(1);
  },
);
