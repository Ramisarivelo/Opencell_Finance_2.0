import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { monthRange } from "@/lib/core/dates";
import { D, ZERO } from "@/lib/core/money";
import { buildCodeSeries } from "@/modules/mrr/engine/codes";
import { toMrrLines } from "@/modules/mrr/engine/reconcile";
import { parseMrrWorkbook } from "@/modules/mrr/workbook-import";

const dir = resolve(process.argv[2] ?? "version forecast");

function closingFromName(name: string): string | null {
  const m = /Cl[oô]ture du (\d{4})(\d{2})\d{2}/i.exec(name);
  return m ? `${m[1]}-${m[2]}` : null;
}

async function main() {
  const files = readdirSync(dir).filter((f) => /\.xlsx$/i.test(f) && !f.startsWith("~$"));
  for (const file of files) {
    const bytes = readFileSync(join(dir, file));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const imported = await parseMrrWorkbook(buffer, file, { closing: closingFromName(file) });
    const closing = imported.closingMonth ?? closingFromName(file);
    console.log(`\n=== ${file} closing=${closing} horizon=${imported.content.horizon.start}..${imported.content.horizon.end}`);
    const months = monthRange(imported.content.horizon.start, imported.content.horizon.end);
    for (const scenario of imported.content.scenarios) {
      const lines = toMrrLines(imported.content).filter((l) => l.scenarioId === scenario.key);
      const series = buildCodeSeries(lines, months);
      const total = months.map((_, i) => series.reduce((a, s) => a.plus(s.mrr[i]), ZERO));
      console.log(`-- ${scenario.code}: lines=${lines.length} codes=${series.length} total@closing=${total[months.indexOf(closing as string)]?.toFixed(0)} max=${total.reduce((a, b) => (b.gt(a) ? b : a), ZERO).toFixed(0)}`);
      const big: string[] = [];
      for (const s of series) {
        s.types.forEach((t, i) => {
          if (["Churn", "Upsell", "New", "Downsell", "Reactivation"].includes(t) && s.delta[i].abs().gte(20000)) {
            big.push(`${months[i]} ${t} ${s.delta[i].toFixed(0)} ${s.code}`);
          }
        });
      }
      console.log(big.slice(0, 40).join("\n"));
      const ci = months.indexOf(closing as string);
      for (const s of series) { if (s.mrr[ci].gte(15000)) console.log(`   top ${s.code} closing=${s.mrr[ci].toFixed(0)} next=${s.mrr[ci+1]?.toFixed(0)} 2m=${s.mrr[ci+2]?.toFixed(0)} first=${s.firstPeriod} lines=${s.lineIds.length}`); }
    }
  }
}
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
void D;
