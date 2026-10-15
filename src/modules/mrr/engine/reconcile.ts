import type { IsoMonth } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { codeKeyOf, type DaxClass } from "./codes";
import type { MrrContent, MrrLine } from "./model";
import { computeScenario } from "./scenario";

/**
 * Rapprochement entre les blocs de mouvements écrits dans un classeur importé (Opening / New /
 * Upsell / Downsell / Churn / Closing) et les mouvements DÉRIVÉS par la règle DAX (`codes.ts`).
 *
 * La règle DAX fait autorité : le classeur ne sert qu'à l'information. Le MRR de clôture doit
 * correspondre exactement ; les écarts de mouvements sont expliqués par catégorie.
 */

export type FileRole = "Opening" | "New" | "Upsell" | "Downsell" | "Churn" | "Closing";

/** Montant d'un bloc du classeur, agrégé par scénario × code projet × mois × rôle. */
export type FileBlockAmount = {
  scenarioKey: string;
  projectCode: string;
  month: IsoMonth;
  role: FileRole;
  amount: string;
};

type Totals = {
  opening: string;
  newMrr: string;
  upsell: string;
  downsell: string;
  churn: string;
  closing: string;
};

export type MonthReconciliation = {
  scenario: string;
  month: IsoMonth;
  file: Totals;
  dax: Totals & { reactivation: string };
  /** DAX − fichier. */
  diff: { newMrr: string; upsell: string; downsell: string; churn: string; closing: string };
  closingOk: boolean;
  movementsOk: boolean;
};

export type DifferenceCategory =
  | "creation_year"
  | "reactivation"
  | "new_product_on_active_code"
  | "product_stopped_on_active_code"
  | "netting"
  | "netting_zero"
  | "label_mismatch"
  | "other";

export const CATEGORY_LABELS: Record<DifferenceCategory, string> = {
  creation_year:
    "Année de création du code : la règle DAX classe New toute variation de l'année civile de première activation, le fichier la classe Upsell / Downsell / Churn",
  reactivation: "Reprise après l'année de création : Reactivation selon la règle DAX, New dans le fichier",
  new_product_on_active_code:
    "Nouveau produit sur un code déjà actif : Upsell / Downsell du code selon la règle DAX (niveau code projet), New dans le fichier (niveau produit)",
  product_stopped_on_active_code:
    "Fin d'un produit sur un code qui reste actif : Downsell du code selon la règle DAX, Churn dans le fichier",
  netting:
    "Compensation entre produits d'un même code : la règle DAX ne retient que le net du code, le fichier compte des mouvements opposés séparément",
  label_mismatch:
    "Même montant net, mais rôle différent dans le classeur (hausse écrite en Downsell, baisse écrite en Upsell, arrêt complet écrit en Downsell) : la règle DAX classe selon le signe et le niveau du code",
  netting_zero:
    "Variations de produits qui se compensent exactement au niveau du code : aucun mouvement selon la règle DAX",
  other: "Autre écart (à examiner)",
};

export type CodeDifference = {
  scenario: string;
  month: IsoMonth;
  projectCode: string;
  daxType: DaxClass;
  daxAmount: string;
  file: { newMrr: string; upsell: string; downsell: string; churn: string };
  category: DifferenceCategory;
};

export type ReconciliationReport = {
  note: string;
  months: MonthReconciliation[];
  differences: CodeDifference[];
  differenceCount: number;
  categories: { category: DifferenceCategory; label: string; count: number; amount: string }[];
  closingMismatches: number;
  comparedMonths: number;
  matchingMonths: number;
};

const NOTE =
  "Les mouvements du module suivent la règle DAX du modèle Power BI (code projet × scénario) ; les blocs New / Upsell / Downsell / Churn du classeur ne servent qu'à ce rapprochement.";

const CENT = new D("0.005");
const near = (a: Dec, b: Dec) => a.minus(b).abs().lt(CENT);
const fmt = (value: Dec) => value.toFixed(2);

export function toMrrLines(content: MrrContent): MrrLine[] {
  return content.lines.map((line, index) => ({
    id: `import:${index}`,
    scenarioId: line.scenarioKey,
    client: line.client,
    projectCode: line.projectCode,
    projectName: line.projectName ?? null,
    product: line.product,
    startDate: line.startDate ?? null,
    frequency: line.frequency,
    vatPercent: line.vatPercent,
    origin: line.origin,
    position: index,
    values: line.values,
  }));
}

type FileCell = Record<FileRole, Dec>;
const emptyCell = (): FileCell => ({
  Opening: ZERO,
  New: ZERO,
  Upsell: ZERO,
  Downsell: ZERO,
  Churn: ZERO,
  Closing: ZERO,
});

export function reconcileMovements(content: MrrContent, blocks: FileBlockAmount[]): ReconciliationReport {
  const lines = toMrrLines(content);
  // Blocs du fichier par scénario × code × mois.
  const byCell = new Map<string, FileCell>();
  const codeLabel = new Map<string, string>();
  const monthsInFile = new Set<string>();
  for (const block of blocks) {
    const key = [block.scenarioKey, codeKeyOf(block.projectCode), block.month].join("\u0001");
    const cell = byCell.get(key) ?? emptyCell();
    cell[block.role] = cell[block.role].plus(block.amount);
    byCell.set(key, cell);
    codeLabel.set(codeKeyOf(block.projectCode), block.projectCode);
    monthsInFile.add(`${block.scenarioKey}\u0001${block.month}`);
  }
  const report: ReconciliationReport = {
    note: NOTE,
    months: [],
    differences: [],
    differenceCount: 0,
    categories: [],
    closingMismatches: 0,
    comparedMonths: 0,
    matchingMonths: 0,
  };
  const categoryTotals = new Map<DifferenceCategory, { count: number; amount: Dec }>();
  for (const scenario of content.scenarios) {
    const computation = computeScenario(
      lines.filter((l) => l.scenarioId === scenario.key),
      content.horizon,
      content.horizon.end,
    );
    const codeIndex = new Map(computation.codes.map((c) => [c.key, c]));
    computation.months.forEach((month, index) => {
      if (index === 0 || !monthsInFile.has(`${scenario.key}\u0001${month}`)) return;
      const file: FileCell = emptyCell();
      const keys = new Set<string>(codeIndex.keys());
      for (const key of byCell.keys()) {
        const [s, code, m] = key.split("\u0001");
        if (s === scenario.key && m === month) keys.add(code);
      }
      for (const code of keys) {
        const cell = byCell.get([scenario.key, code, month].join("\u0001"));
        const series = codeIndex.get(code);
        const fileCell = cell ?? emptyCell();
        for (const role of Object.keys(file) as FileRole[]) file[role] = file[role].plus(fileCell[role]);
        const type = series?.types[index] ?? "No MRR";
        const amount = series && type !== "Carry-over" && type !== "No MRR" ? series.delta[index] : ZERO;
        // Équivalence de montant : Reactivation est comparée au New du fichier.
        const expected = {
          New: type === "New" || type === "Reactivation" ? amount : ZERO,
          Upsell: type === "Upsell" ? amount : ZERO,
          Downsell: type === "Downsell" ? amount : ZERO,
          Churn: type === "Churn" ? amount : ZERO,
        };
        const addDifference = (category: DifferenceCategory) => {
          const moved = fileCell.New.abs()
            .plus(fileCell.Upsell.abs())
            .plus(fileCell.Downsell.abs())
            .plus(fileCell.Churn.abs());
          const total = categoryTotals.get(category) ?? { count: 0, amount: ZERO };
          total.count += 1;
          total.amount = total.amount.plus(moved.gt(amount.abs()) ? moved : amount.abs());
          categoryTotals.set(category, total);
          report.differenceCount += 1;
          if (report.differences.length < 300) {
            report.differences.push({
              scenario: scenario.code,
              month,
              projectCode: series?.code ?? codeLabel.get(code) ?? code,
              daxType: type,
              daxAmount: fmt(amount),
              file: {
                newMrr: fmt(fileCell.New),
                upsell: fmt(fileCell.Upsell),
                downsell: fmt(fileCell.Downsell),
                churn: fmt(fileCell.Churn),
              },
              category,
            });
          }
        };
        const same =
          near(expected.New, fileCell.New) &&
          near(expected.Upsell, fileCell.Upsell) &&
          near(expected.Downsell, fileCell.Downsell) &&
          near(expected.Churn, fileCell.Churn);
        if (type === "Reactivation" && same) {
          // Même montant, libellé différent : écart de catégorie à signaler.
          addDifference("reactivation");
        }
        if (same) continue;
        addDifference(categorize(type, fileCell, amount));
      }
      const bridge = computation.monthly[index];
      const closingOk = near(bridge.closing, file.Closing);
      const diff = {
        newMrr: fmt(bridge.newMrr.plus(bridge.reactivation).minus(file.New)),
        upsell: fmt(bridge.upsell.minus(file.Upsell)),
        downsell: fmt(bridge.downsell.minus(file.Downsell)),
        churn: fmt(bridge.churn.minus(file.Churn)),
        closing: fmt(bridge.closing.minus(file.Closing)),
      };
      const movementsOk = ["newMrr", "upsell", "downsell", "churn"].every((k) =>
        near(new D(diff[k as keyof typeof diff]), ZERO),
      );
      report.comparedMonths += 1;
      if (closingOk) {
        if (movementsOk) report.matchingMonths += 1;
      } else report.closingMismatches += 1;
      report.months.push({
        scenario: scenario.code,
        month,
        file: {
          opening: fmt(file.Opening),
          newMrr: fmt(file.New),
          upsell: fmt(file.Upsell),
          downsell: fmt(file.Downsell),
          churn: fmt(file.Churn),
          closing: fmt(file.Closing),
        },
        dax: {
          opening: fmt(bridge.opening),
          newMrr: fmt(bridge.newMrr),
          reactivation: fmt(bridge.reactivation),
          upsell: fmt(bridge.upsell),
          downsell: fmt(bridge.downsell),
          churn: fmt(bridge.churn),
          closing: fmt(bridge.closing),
        },
        diff,
        closingOk,
        movementsOk,
      });
    });
  }
  report.categories = [...categoryTotals.entries()]
    .map(([category, total]) => ({
      category,
      label: CATEGORY_LABELS[category],
      count: total.count,
      amount: fmt(total.amount),
    }))
    .sort((a, b) => b.count - a.count);
  return report;
}

function categorize(type: DaxClass, file: FileCell, amount: Dec): DifferenceCategory {
  if (type === "Carry-over" || type === "No MRR") return "netting_zero";
  if (type === "New") return "creation_year";
  if (type === "Reactivation") return "reactivation";
  if (!file.New.eq(0) && (type === "Upsell" || type === "Downsell" || type === "Churn")) {
    return "new_product_on_active_code";
  }
  if (!file.Churn.eq(0) && type === "Downsell") return "product_stopped_on_active_code";
  const net = file.New.plus(file.Upsell).plus(file.Downsell).plus(file.Churn);
  if (near(net, amount)) return "label_mismatch";
  const positives = file.New.gt(0) || file.Upsell.gt(0);
  const negatives = file.Downsell.lt(0) || file.Churn.lt(0);
  if (positives && negatives) return "netting";
  return "other";
}
