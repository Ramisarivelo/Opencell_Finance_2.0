import { describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import type { DaxRow } from "./client";
import {
  extractFactForecast,
  fetchScope,
  loadFactForecast,
  resolveColumns,
  storeFactForecastSnapshot,
} from "./fact-forecast";
import {
  missingColumns,
  normalizeColumns,
  parseLooseNumber,
  parsePeriodMonth,
  toForecastLine,
} from "./fact-forecast-parse";

describe("parsePeriodMonth", () => {
  const cases: [unknown, string | null][] = [
    ["2026-03-01", "2026-03"],
    ["2026-03-01T00:00:00", "2026-03"],
    ["2026-03-31T23:59:59Z", "2026-03"],
    ["2026-03", "2026-03"],
    ["202603", "2026-03"],
    [202603, "2026-03"],
    ["20260315", "2026-03"],
    [46082, "2026-03"], // 2026-03-01 (jour sériel Excel)
    ["46082", "2026-03"],
    ["03/2026", "2026-03"],
    ["15/03/2026", "2026-03"],
    ["mars-26", "2026-03"],
    ["janv.-26", "2026-01"],
    ["févr. 2026", "2026-02"],
    ["Sept-26", "2026-09"],
    ["Dec 2026", "2026-12"],
    ["août 26", "2026-08"],
    [new Date(Date.UTC(2026, 6, 14)), "2026-07"],
    ["", null],
    [null, null],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${expected}`, () => {
      expect(parsePeriodMonth(input).month).toBe(expected);
    });
  }
  it("signale une période illisible", () => {
    const result = parsePeriodMonth("n'importe quoi");
    expect(result.month).toBeNull();
    expect(result.error).toContain("illisible");
    expect(parsePeriodMonth("2026-13").month).toBeNull();
  });
});

describe("parseLooseNumber (comme DAX VALUE, repli sans valeur)", () => {
  const cases: [unknown, string | null][] = [
    ["1234.5", "1234.5"],
    ["1 234,50", "1234.5"],
    ["1.234,50", "1234.5"],
    ["1,234.50", "1234.5"],
    ["12 000 €", "12000"],
    ["(250,00)", "-250"],
    ["-80", "-80"],
    [42, "42"],
    ["", null],
    ["abc", null],
    ["n/a", null],
    [null, null],
    [Number.NaN, null],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} → ${expected}`, () => {
      expect(parseLooseNumber(input)?.toString() ?? null).toBe(expected);
    });
  }
});

describe("lecture d'une ligne prévisionnelle", () => {
  it("renomme les colonnes sans tenir compte de la casse ni de la ponctuation", () => {
    const v = normalizeColumns({ "long CODE": "A", LONG_code2: "x", "Revenue Sub-Category": "S", mrr: "5" });
    expect(v.longCode).toBe("A");
    expect(v.revenueSubCategory).toBe("S");
    expect(v.mrr).toBe("5");
  });

  it("tolère les colonnes facultatives absentes et les nombres en texte", () => {
    const { line, periodError, mrrError } = toForecastLine({
      "Long code": "SU-ACME-01",
      Scenario: "Base case",
      Source: "Forecast",
      Period: "mars-26",
      MRR: "1 250,50",
      "Base Amount Ex VAT": "abc",
    });
    expect(line.longCode).toBe("SU-ACME-01");
    expect(line.periodMonth).toBe("2026-03");
    expect(line.mrr).toBe("1250.50");
    expect(line.baseAmountExVat).toBeNull();
    expect(line.endCustomer).toBeNull();
    expect(periodError).toBeUndefined();
    expect(mrrError).toBeUndefined();
    expect(toForecastLine({ MRR: "zzz", Period: "??" })).toMatchObject({ mrrError: true });
    expect(toForecastLine({ Period: "??" }).periodError).toContain("illisible");
  });

  it("liste les colonnes facultatives manquantes", () => {
    expect(missingColumns({ "Long code": "x", MRR: "1" })).toContain("endcustomer");
    expect(missingColumns({ "Long code": "x", MRR: "1" })).not.toContain("mrr");
  });
});

/** Faux modèle Power BI : interprète les trois formes de requête émises par l'extracteur. */
function fakeModel(rows: DaxRow[], limit = 4) {
  const queries: string[] = [];
  const run = async (query: string): Promise<DaxRow[]> => {
    queries.push(query);
    if (query.startsWith("EVALUATE TOPN(1")) return [rows[0] ?? {}];
    if (query.includes("SUMMARIZECOLUMNS")) {
      const groups = new Map<string, DaxRow>();
      for (const row of rows) {
        const key = `${row.Source}|${row.TransType}|${row.Scenario}`;
        const g = groups.get(key) ?? {
          Source: row.Source,
          TransType: row.TransType,
          Scenario: row.Scenario,
          Rows: 0,
        };
        g.Rows = Number(g.Rows) + 1;
        groups.set(key, g);
      }
      return [...groups.values()];
    }
    const scoped = rows.filter((row) => {
      if (["pennylane", "legacy"].includes(String(row.Source).toLowerCase())) return false;
      const scenario = /\[Scenario\] = "([^"]*)"/.exec(query);
      if (scenario && row.Scenario !== scenario[1]) return false;
      if (query.includes("ISBLANK('Fact_Revenue'[Scenario])") && row.Scenario !== null) return false;
      const prefix = /LEFT\('Fact_Revenue'\[Long code\], (\d+)\) = "([^"]*)"/.exec(query);
      if (prefix && String(row["Long code"]).slice(0, Number(prefix[1])) !== prefix[2]) return false;
      const exact = /\[Long code\] = "([^"]*)"/.exec(query);
      if (!prefix && exact && row["Long code"] !== exact[1]) return false;
      return true;
    });
    if (query.startsWith("EVALUATE DISTINCT")) {
      const length = Number(/LEFT\('Fact_Revenue'\[Long code\], (\d+)\)\)\)$/.exec(query)?.[1]);
      return [...new Set(scoped.map((r) => String(r["Long code"]).slice(0, length)))].map((p) => ({ p }));
    }
    if (scoped.length > limit) throw new Error("Limite de lignes Power BI atteinte");
    return scoped.map((r) => ({ ...r }));
  };
  return { run, queries };
}

const model: DaxRow[] = [
  {
    Source: "Pennylane",
    TransType: "Invoice",
    Scenario: "Base case",
    "Long code": "AAA-1",
    Period: "2026-01-01",
    MRR: "10",
  },
  {
    Source: "Forecast",
    TransType: "Forecast",
    Scenario: "Base case",
    "Long code": "AAA-1",
    Period: "2026-11-01",
    MRR: "100",
  },
  {
    Source: "Forecast",
    TransType: "Forecast",
    Scenario: "Base case",
    "Long code": "AAA-2",
    Period: "2026-11-01",
    MRR: "200",
  },
  {
    Source: "Forecast",
    TransType: "Forecast",
    Scenario: "Base case",
    "Long code": "AB-3",
    Period: "2026-12-01",
    MRR: "300",
  },
  {
    Source: "Forecast",
    TransType: "Forecast",
    Scenario: "Base case",
    "Long code": "AB",
    Period: "2026-12-01",
    MRR: "50",
  },
  {
    Source: "Accrual",
    TransType: "Accrual",
    Scenario: "Base case",
    "Long code": "B-1",
    Period: "2026-12-01",
    MRR: "1",
  },
  {
    Source: "Forecast",
    TransType: "Forecast",
    Scenario: "Sales case",
    "Long code": "AAA-1",
    Period: "2026-11-01",
    MRR: "120",
  },
  {
    Source: "Forecast",
    TransType: "Forecast",
    Scenario: null,
    "Long code": "",
    Period: "2026-12-01",
    MRR: "7",
  },
];

describe("extraction Fact_Revenue prévisionnelle", () => {
  it("découvre Source / Scenario, exclut Pennylane / Legacy et découpe par préfixe de Long code", async () => {
    const { run, queries } = fakeModel(model, 3);
    const result = await extractFactForecast(run, "ds");
    expect(result.discovery.map((d) => d.source)).toContain("Pennylane");
    expect(result.discovery.find((d) => d.source === "Pennylane")?.real).toBe(true);
    expect(result.discovery.find((d) => d.source === "Forecast")?.real).toBe(false);
    expect(result.lines).toHaveLength(7);
    expect(result.lines.some((l) => l.source === "Pennylane")).toBe(false);
    expect(result.hasMrrColumn).toBe(true);
    // Le scénario « Base case » (5 lignes > limite 3) a été découpé : plusieurs requêtes de lignes.
    expect(queries.filter((q) => q.includes("LEFT('Fact_Revenue'[Long code]")).length).toBeGreaterThan(2);
    expect(result.lines.map((l) => l.longCode ?? "").sort()).toEqual([
      "",
      "AAA-1",
      "AAA-1",
      "AAA-2",
      "AB",
      "AB-3",
      "B-1",
    ]);
  });

  it("signale les colonnes facultatives absentes", async () => {
    const { run } = fakeModel(
      [
        {
          Source: "Forecast",
          Scenario: "Base case",
          "Long code": "A",
          Period: "202611",
          "Base Amount Ex VAT": "12",
        },
      ],
      10,
    );
    const result = await extractFactForecast(run, "ds");
    expect(result.hasMrrColumn).toBe(false);
    expect(result.warnings.join(" ")).toContain("mrr");
    expect(result.lines[0].periodMonth).toBe("2026-11");
  });

  it("refuse un modèle sans colonne Source", async () => {
    const run = async () => [{ "Long code": "x", Scenario: "y" }];
    await expect(extractFactForecast(run, "ds")).rejects.toThrow(/source/);
  });

  it("fetchScope remonte l'erreur d'un code exact trop gros", async () => {
    const run = async (query: string) => {
      if (query.includes("DISTINCT")) return [{ p: "A" }];
      throw new Error("trop gros");
    };
    await expect(
      fetchScope(run, { scenario: null, code: { kind: "all" } }, resolveColumns({ "Long code": 1 })),
    ).rejects.toThrow("trop gros");
  });
});

describe("instantané prévisionnel", () => {
  it("stocke, remplace et relit sans toucher à l'instantané des factures réelles", async () => {
    const db = await createTestDb();
    const { run } = fakeModel(model, 100);
    const extraction = await extractFactForecast(run, "ds");
    await storeFactForecastSnapshot(db, { ...extraction, actor: "a@b.c" });
    await storeFactForecastSnapshot(db, {
      ...extraction,
      lines: extraction.lines.slice(0, 2),
      actor: "a@b.c",
    });
    const loaded = await loadFactForecast(db);
    expect(loaded.snapshot?.rowCount).toBe(2);
    expect(loaded.lines).toHaveLength(2);
    expect(loaded.snapshot?.discovery.length).toBeGreaterThan(0);
    expect(loaded.lines[0].periodMonth).toBe("2026-11");
    expect(loaded.lines[0].mrr).toBe("100.00");
  });
});
