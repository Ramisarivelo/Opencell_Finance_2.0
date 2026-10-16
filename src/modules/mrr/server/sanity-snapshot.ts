import { type IsoMonth, todayParis } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import { D, type Dec, toDecimal, ZERO } from "@/lib/core/money";
import type { Db } from "@/lib/db";
import { loadFactRevenueRows } from "@/lib/integrations/powerbi/fact-revenue";
import { TOTAL_JUMP_RATIO } from "../engine/sanity";

/** MRR total réel par mois (colonne MRR de Fact_Revenue, une fois par ligne). */
export function realMonthlyTotals(lines: { periodMonth?: string | null; mrr?: string | null }[]) {
  const totals = new Map<IsoMonth, Dec>();
  for (const line of lines) {
    const mrr = toDecimal(line.mrr);
    if (!mrr || !line.periodMonth) continue;
    totals.set(line.periodMonth, (totals.get(line.periodMonth) ?? ZERO).plus(mrr));
  }
  return totals;
}

/**
 * Contrôles de vraisemblance après actualisation de Fact_Revenue : variation mensuelle du MRR réel total
 * au-delà de ±20 % (mois passés ou courant, 24 derniers mois), absence de MRR. Jamais bloquant.
 */
export async function refreshSanityWarnings(db: Db): Promise<string[]> {
  const facts = await loadFactRevenueRows(db);
  if (!facts.snapshot) return [];
  const out: string[] = [];
  const totals = realMonthlyTotals(facts.lines);
  if (totals.size === 0) {
    out.push(
      "Contrôle : aucune valeur de la colonne MRR dans Fact_Revenue (colonne absente ou vide) : le MRR réel ne peut pas être calculé.",
    );
    return out;
  }
  const today = todayParis().slice(0, 7);
  const months = [...totals.keys()].filter((m) => m <= today).sort();
  const recent = months.slice(-24);
  const fmt = (value: Dec) =>
    new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value.toNumber());
  let flagged = 0;
  for (let i = 1; i < recent.length; i++) {
    const prev = totals.get(recent[i - 1]) ?? ZERO;
    const now = totals.get(recent[i]) ?? ZERO;
    if (prev.lte(0)) continue;
    const change = now.minus(prev).div(prev);
    if (change.abs().gt(TOTAL_JUMP_RATIO) && flagged++ < 6) {
      out.push(
        `Contrôle : MRR réel total ${frMonth(recent[i], true)} : ${fmt(prev)} → ${fmt(now)} (${change.gt(0) ? "+" : ""}${change.times(100).toFixed(0)} %), au-delà de ±20 %.`,
      );
    }
  }
  const peak = [...totals.values()].reduce((a, b) => (b.gt(a) ? b : a), new D(0));
  if (recent.length) {
    const last = totals.get(recent[recent.length - 1]) ?? ZERO;
    if (last.gt(0) && peak.gt(last.times(3))) {
      out.push(
        `Contrôle : un mois de Fact_Revenue porte un MRR de ${fmt(peak)}, plus de 3 fois le dernier mois (${fmt(last)}). Vérifier les lignes en double.`,
      );
    }
  }
  return out;
}
