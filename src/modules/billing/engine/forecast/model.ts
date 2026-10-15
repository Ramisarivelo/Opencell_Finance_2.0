import type { BillingSource, MrrSourceRecord } from "@/lib/contracts/billing-source";
import { type IsoDate, type IsoMonth, monthOf } from "@/lib/core/dates";
import { type Dec, dec, toDecimal, ZERO } from "@/lib/core/money";
import { orderedScenarios } from "../scenarios";
import type { SourceRef } from "./types";

/**
 * Modèle du moteur (port de `MrrLine`, `ServiceLine`, `ScenarioData` et
 * `scenarios_from_reader`) : chaque ligne MRR porte ses six blocs alignés.
 */

export const MOVEMENTS = ["Churn", "Downsell", "Upsell", "New"] as const;
export type Movement = (typeof MOVEMENTS)[number];
export const ROLES = ["Opening", ...MOVEMENTS, "Closing"] as const;
export type EngineFormat = "v6" | "v2" | "mrr_module";

export type CellRef = { sourceId: string; cell: string | null; row: number };

export type MrrLine = {
  scenario: string;
  sheet: string;
  row: number;
  customer: string;
  dealStatus: string | null;
  projectCode: string | null;
  projectName: string | null;
  subCategory: string | null;
  billingMode: string | null;
  renewalDate: IsoDate | null;
  billingStartDate: IsoDate | null;
  startDate: IsoDate | null;
  closing: Map<IsoMonth, Dec>;
  opening: Map<IsoMonth, Dec>;
  movements: Record<Movement, Map<IsoMonth, Dec>>;
  cells: Map<IsoMonth, Partial<Record<string, CellRef>>>;
  lineNumber: number | null;
  lineKey: string | null;
  fmt: EngineFormat;
  /** TVA explicite de la source (module MRR), par mois, en ratio. */
  vatByMonth: Map<IsoMonth, Dec>;
};

export type ServiceLine = {
  customer: string;
  values: Map<IsoMonth, { amount: Dec; ref: SourceRef | null }>;
  projectCode: string | null;
  projectName: string | null;
  subCategory: string | null;
  key: string;
  vatByMonth: Map<IsoMonth, Dec>;
};

export type ScenarioData = {
  code: string;
  sheet: string;
  months: IsoMonth[];
  lines: MrrLine[];
  services: ServiceLine[];
  fmt: EngineFormat;
};

function vatRatio(percent: string | null): Dec | null {
  if (percent === null || percent === undefined || percent === "") return null;
  try {
    const value = toDecimal(percent);
    return value === null ? null : value.div(100);
  } catch {
    return null;
  }
}

/** Reconstruit les lignes MRR (six blocs alignés par clé de ligne) et les services d'une source. */
export function scenariosFromSource(source: BillingSource): Map<string, ScenarioData> {
  const fmt: EngineFormat = source.metadata.format;
  const perLineServices = fmt === "v6" || fmt === "mrr_module";
  const byScenario = new Map<string, MrrSourceRecord[]>();
  for (const record of source.records) {
    const list = byScenario.get(record.scenario);
    if (list) list.push(record);
    else byScenario.set(record.scenario, [record]);
  }
  const out = new Map<string, ScenarioData>();
  for (const code of orderedScenarios(byScenario.keys())) {
    const subset = byScenario.get(code) ?? [];
    if (!subset.length) continue;
    const months = [...new Set(subset.map((r) => monthOf(r.period)))].sort();
    const sheet = subset[0].sourceSheet;

    // Licences : regroupement par clé de ligne, puis par bloc ; ordre du bloc Closing.
    const groups = new Map<string, Map<string, MrrSourceRecord[]>>();
    for (const record of subset) {
      if (record.revenueCategory !== "Licensing") continue;
      const blocks = groups.get(record.rowKey) ?? new Map<string, MrrSourceRecord[]>();
      groups.set(record.rowKey, blocks);
      const list = blocks.get(record.sourceBlock) ?? [];
      list.push(record);
      blocks.set(record.sourceBlock, list);
    }
    const ordered = [...groups.entries()]
      .filter(([, blocks]) => blocks.has("Closing"))
      .map(([key, blocks]) => {
        const closing = [...(blocks.get("Closing") ?? [])].sort((a, b) =>
          a.period < b.period ? -1 : a.period > b.period ? 1 : 0,
        );
        return { key, blocks, first: closing[0] };
      })
      .sort((a, b) => a.first.sourceRow - b.first.sourceRow);

    const lines: MrrLine[] = [];
    for (const { key, blocks, first } of ordered) {
      const line: MrrLine = {
        scenario: code,
        sheet,
        row: first.sourceRow,
        customer: first.endCustomer ?? "",
        dealStatus: first.dealStatus,
        projectCode: first.projectCode,
        projectName: first.projectName,
        subCategory: first.revenueSubcategory,
        billingMode: first.billingMode,
        renewalDate: first.annualRenewalDate,
        billingStartDate: first.billingStartDate,
        startDate: first.startDate,
        closing: new Map(),
        opening: new Map(),
        movements: { Churn: new Map(), Downsell: new Map(), Upsell: new Map(), New: new Map() },
        cells: new Map(),
        lineNumber: fmt === "v6" ? first.lineNumber : null,
        lineKey: fmt === "v2" ? null : key,
        fmt,
        vatByMonth: new Map(),
      };
      for (const role of ROLES) {
        const records = blocks.get(role);
        if (!records) continue; // alignement déjà contrôlé par le lecteur
        const values = new Map<IsoMonth, Dec>();
        for (const record of records) {
          const month = monthOf(record.period);
          if (role === "Closing") {
            const vat = vatRatio(record.mrrVatPercent);
            if (vat !== null) line.vatByMonth.set(month, vat);
          }
          values.set(month, dec(record.amount));
          const cells = line.cells.get(month) ?? {};
          cells[role] = { sourceId: record.sourceId, cell: record.sourceCell, row: record.sourceRow };
          line.cells.set(month, cells);
        }
        if (role === "Closing") line.closing = values;
        else if (role === "Opening") line.opening = values;
        else line.movements[role] = values;
      }
      for (const month of months) {
        if (!line.closing.has(month)) line.closing.set(month, ZERO);
        if (!line.opening.has(month)) line.opening.set(month, ZERO);
        for (const movement of MOVEMENTS) {
          if (!line.movements[movement].has(month)) line.movements[movement].set(month, ZERO);
        }
      }
      lines.push(line);
    }

    // Professional services : une ligne par ligne source (v6, module MRR) ou par client (v2).
    const services = new Map<string, ServiceLine>();
    for (const record of subset) {
      if (record.revenueCategory !== "Professional Services") continue;
      const customer = record.endCustomer?.trim();
      if (!customer) continue;
      const key = perLineServices ? record.rowKey : customer;
      let service = services.get(key);
      if (!service) {
        service = {
          customer,
          key,
          values: new Map(),
          projectCode: perLineServices ? record.projectCode : null,
          projectName: perLineServices ? record.projectName : null,
          subCategory: perLineServices ? record.revenueSubcategory : null,
          vatByMonth: new Map(),
        };
        services.set(key, service);
      }
      const month = monthOf(record.period);
      const vat = vatRatio(record.mrrVatPercent);
      if (vat !== null) service.vatByMonth.set(month, vat);
      // Format v2 : plusieurs lignes d'un même client s'additionnent.
      const previous = service.values.get(month)?.amount ?? ZERO;
      service.values.set(month, {
        amount: previous.plus(dec(record.amount)),
        ref: {
          sourceId: record.sourceId,
          sheet: record.sourceSheet,
          row: record.sourceRow,
          cell: record.sourceCell,
          role: "Professional Services",
        },
      });
    }
    out.set(code, { code, sheet, months, lines, services: [...services.values()], fmt });
  }
  return out;
}
