import type { IsoMonth } from "@/lib/core/dates";
import { D } from "@/lib/core/money";
import { isNegativeAllowedCustomer } from "@/lib/core/negative-customer";
import { norm } from "@/lib/core/text";
import { isActualMonth, type VersionData } from "./model";

/**
 * MRR négatif : un avoir (credit note) légitime dans les données réelles comme prévisionnelles.
 * Les clients NBN et NBI sont exclus : leurs avoirs sont attendus, donc jamais signalés.
 * Jamais bloquant : un contrôle d'avertissement demande de confirmer « c'est un avoir » pour chaque
 * cellule (scénario × ligne × mois). Une confirmation est liée à l'identité de la ligne et au montant
 * confirmé : si le montant change, elle est caduque.
 */

export type NegativeAck = {
  id: string;
  scenarioCode: string;
  client: string;
  projectCode: string;
  product: string;
  month: IsoMonth;
  /** Montant négatif confirmé (chaîne décimale). */
  amount: string;
  note: string | null;
  confirmedBy: string;
  confirmedAt: string;
};

export type NegativeItem = {
  /** Clé d'identité normalisée (scénario, client, projet, produit, mois). */
  key: string;
  scenarioId: string;
  scenarioCode: string;
  scenarioLabel: string;
  lineId: string;
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  month: IsoMonth;
  amount: string;
  actual: boolean;
  /** Confirmation valable (même montant), sinon null. */
  ack: NegativeAck | null;
};

export function negativeKey(cell: {
  scenarioCode: string;
  client: string;
  projectCode: string;
  product: string;
  month: string;
}): string {
  return [cell.scenarioCode, cell.client, cell.projectCode, cell.product, cell.month]
    .map((v) => norm(v))
    .join("\u0000");
}

/** Chaque cellule négative de la version, avec sa confirmation si elle est encore valable. */
export function listNegatives(
  data: Pick<VersionData, "scenarios" | "lines" | "closingMonth">,
  acks: NegativeAck[] = [],
): NegativeItem[] {
  const byKey = new Map(acks.map((ack) => [negativeKey(ack), ack]));
  const items: NegativeItem[] = [];
  for (const scenario of data.scenarios) {
    for (const line of data.lines) {
      if (line.scenarioId !== scenario.id || isNegativeAllowedCustomer(line.client)) continue;
      for (const [month, value] of Object.entries(line.values)) {
        const amount = new D(value);
        if (!amount.lt(0)) continue;
        const key = negativeKey({
          scenarioCode: scenario.code,
          client: line.client,
          projectCode: line.projectCode,
          product: line.product,
          month,
        });
        const ack = byKey.get(key);
        items.push({
          key,
          scenarioId: scenario.id,
          scenarioCode: scenario.code,
          scenarioLabel: scenario.label,
          lineId: line.id,
          client: line.client,
          projectCode: line.projectCode,
          projectName: line.projectName ?? null,
          product: line.product,
          month,
          amount: amount.toFixed(2),
          actual: isActualMonth(month, data.closingMonth),
          ack: ack && new D(ack.amount).eq(amount) ? ack : null,
        });
      }
    }
  }
  return items.sort(
    (a, b) =>
      a.scenarioCode.localeCompare(b.scenarioCode) ||
      a.projectCode.localeCompare(b.projectCode) ||
      a.client.localeCompare(b.client) ||
      a.product.localeCompare(b.product) ||
      a.month.localeCompare(b.month),
  );
}

export function unconfirmedCount(items: NegativeItem[]): number {
  return items.filter((item) => !item.ack).length;
}
