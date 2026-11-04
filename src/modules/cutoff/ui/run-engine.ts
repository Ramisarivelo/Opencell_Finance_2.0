import type { CutoffEngine, EngineContext } from "../core/engine";
import { checkBalance } from "../core/journal";
import type { Row } from "../core/types";
import { localizeMessage, type Translator } from "./localize";

/** Calcul, contrôles, écriture et totaux d'un type d'écriture pour des lignes données. */
export function runEngine(engine: CutoffEngine, rows: Row[], context: EngineContext, t: Translator) {
  let calculationError = "";
  let computed = rows;
  try {
    computed = engine.compute(rows, context);
  } catch (e) {
    calculationError = localizeMessage(t, String(e));
  }
  const validation = engine.validate(computed, context);
  const journal = engine.buildJournal(computed, context, validation);
  const balance = checkBalance(journal.lines);
  const totals = engine.totals(computed);
  const canGenerate =
    !validation.hasBlocking && journal.exportAllowed && balance.balanced && journal.lines.length > 0;
  const hintKey = !rows.length
    ? "addRows"
    : validation.hasBlocking
      ? "fixBlocking"
      : !journal.lines.length
        ? "noEntry"
        : !balance.balanced
          ? "unbalanced"
          : null;
  return { computed, validation, journal, balance, totals, canGenerate, hintKey, calculationError };
}

export type EngineRun = ReturnType<typeof runEngine>;
