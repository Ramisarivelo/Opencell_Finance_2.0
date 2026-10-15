import { describe, expect, it } from "vitest";
import { gridFromWorkbook } from "@/modules/billing/engine/reader/grid";
import { readMrrWorkbook } from "@/modules/billing/engine/reader/read-mrr";
import type { VersionData } from "./engine/model";
import { exportFileName, exportMrr, exportWarnings, parseMrrWorkbook } from "./workbook";

/** Jeu synthétique (aucune donnée réelle) : deux scénarios, un churn, un upsell, un new, des PS. */
function synthetic(overrides: Partial<VersionData> = {}): VersionData {
  const months = [
    "2025-12",
    "2026-01",
    "2026-02",
    "2026-03",
    "2026-04",
    "2026-05",
    "2026-06",
    "2026-07",
    "2026-08",
    "2026-09",
    "2026-10",
    "2026-11",
    "2026-12",
  ];
  const flat = (from: number, amount: number, until = months.length) =>
    Object.fromEntries(months.slice(from, until).map((m) => [m, amount.toFixed(2)]));
  const lines = (scenarioId: string, bump: number) => [
    {
      id: `${scenarioId}-1`,
      scenarioId,
      client: "Acme",
      projectCode: "SU-ACME-01",
      projectName: "Plateforme",
      product: "License Enterprise",
      startDate: "2025-01-01",
      frequency: "Annual" as const,
      vatPercent: "20" as const,
      origin: "import" as const,
      position: 0,
      values: { ...flat(0, 1000), ...flat(6, 1000 + bump) },
    },
    {
      id: `${scenarioId}-2`,
      scenarioId,
      client: "Globex",
      projectCode: "SU-GLO-02",
      projectName: "-",
      product: "SaaS Hosting",
      startDate: null,
      frequency: "Monthly" as const,
      vatPercent: "20" as const,
      origin: "import" as const,
      position: 1,
      values: { ...flat(0, 500, 8) },
    },
    {
      id: `${scenarioId}-3`,
      scenarioId,
      client: "Initech",
      projectCode: "SU-INI-03",
      projectName: "Support",
      product: "Advanced Support",
      startDate: null,
      frequency: "Quarterly" as const,
      vatPercent: null,
      origin: "manual" as const,
      position: 2,
      values: { ...flat(5, 300 + bump) },
    },
  ];
  const ps = (scenarioId: string) => [
    {
      id: `${scenarioId}-p1`,
      scenarioId,
      client: "Acme",
      projectCode: "PS-ACME-01",
      projectName: "Migration",
      product: "Expertise Services",
      month: "2026-02",
      amount: "4000.00",
      vatPercent: "20" as const,
      source: "import" as const,
      sourceSheet: null,
      sourceCell: null,
    },
    {
      id: `${scenarioId}-p2`,
      scenarioId,
      client: "Acme",
      projectCode: "PS-ACME-01",
      projectName: "Migration",
      product: "Expertise Services",
      month: "2026-11",
      amount: "1500.00",
      vatPercent: "20" as const,
      source: "manual" as const,
      sourceSheet: null,
      sourceCell: null,
    },
  ];
  return {
    version: {
      id: "11111111-1111-4111-8111-111111111111",
      mrrId: "m",
      number: 2,
      status: "DRAFT",
      revision: 1,
      parentVersionId: null,
      origin: "import",
      note: null,
      label: null,
      actualsSource: "none",
      actualsSyncedAt: null,
      createdAt: "2026-10-01T00:00:00Z",
      createdBy: "t@example.test",
      updatedAt: "2026-10-01T00:00:00Z",
      updatedBy: "t@example.test",
      validatedAt: null,
      validatedBy: null,
    },
    closingMonth: "2026-09",
    horizon: { start: "2025-12", end: "2026-12" },
    scenarios: [
      { id: "bc", code: "BC", label: "Board - Forecast", position: 0 },
      { id: "sf", code: "SF", label: "Sales - Funnel", position: 1 },
    ],
    lines: [...lines("bc", 0), ...lines("sf", 250)],
    ps: [...ps("bc"), ...ps("sf")],
    ...overrides,
  };
}

async function buffer(data: VersionData) {
  const book = await exportMrr(data);
  return (await book.xlsx.writeBuffer()) as ArrayBuffer;
}

describe("export au format MRR final", () => {
  it("produit Summary + une feuille par scénario aux en-têtes de référence", async () => {
    const book = await exportMrr(synthetic());
    expect(book.worksheets.map((s) => s.name)).toEqual(["Summary", "Board - Forecast", "Sales - Funnel"]);
    const sheet = book.getWorksheet("Board - Forecast");
    expect(sheet?.getCell("D1").value).toBe("Project Code");
    expect(sheet?.getCell("E1").value).toBe("Project Name");
    expect(sheet?.getCell("G1").value).toBe("Billing frequency");
    expect(sheet?.getCell("H1").value).toBe("Start date");
    expect(sheet?.getCell("A3").value).toBe("RECURRING REVENUE");
    expect(sheet?.getCell("B5").value).toBe("Opening MRR");
    expect(sheet?.getCell("B10").value).toBe("Closing MRR");
    expect(sheet?.getCell("D13").value).toBe("SU-ACME-01");
    expect(sheet?.getCell("E13").value).toBe("Plateforme");
    expect(sheet?.views[0]).toMatchObject({ state: "frozen", xSplit: 8, ySplit: 1 });
    expect(exportFileName(synthetic())).toBe("MRR_Cloture-du-20260930_v2.xlsx");
  });

  it("est relu par les lecteurs de la Base de facturation sans erreur ni écart de contrôle", async () => {
    const data = synthetic();
    const bytes = await buffer(data);
    const { readWorkbook } = await import("@/lib/excel/workbook");
    const grid = gridFromWorkbook(await readWorkbook(bytes));
    const read = readMrrWorkbook(grid, { sourceName: exportFileName(data), sha256: "x" });
    expect(read.source.errors).toEqual([]);
    expect(read.source.metadata.format).toBe("v6");
    expect(read.source.metadata.scenarios).toEqual(["BC", "MC"]);
    expect(read.source.metadata.closingMonth).toBe("2026-09");
    const codes = read.source.warnings.map((w) => w.code);
    for (const code of ["ROLLFORWARD", "SUMMARY_CLOSING", "SERVICES_TOTAL", "CUSTOMER_REVENUE"]) {
      expect(codes).not.toContain(code);
    }
    const closing = read.source.records.filter(
      (r) => r.scenario === "BC" && r.sourceBlock === "Closing" && r.period === "2026-07-01",
    );
    expect(closing.map((r) => r.amount).sort()).toEqual(["1000", "300", "500"].sort());
  });

  it("aller-retour : export → import module conserve identités, valeurs, PS et noms de projet", async () => {
    const data = synthetic();
    const imported = await parseMrrWorkbook(await buffer(data), exportFileName(data));
    expect(imported.closingMonth).toBe("2026-09");
    expect(imported.content.horizon).toEqual({ start: "2025-12", end: "2026-12" });
    expect(imported.content.scenarios.map((s) => s.code)).toEqual(["BC", "SF"]);
    for (const scenarioKey of ["BC", "SF"]) {
      const source = data.lines.filter((l) => l.scenarioId === scenarioKey.toLowerCase());
      const got = imported.content.lines.filter((l) => l.scenarioKey === scenarioKey);
      expect(got).toHaveLength(source.length);
      for (const line of source) {
        const match = got.find((l) => l.client === line.client && l.projectCode === line.projectCode);
        expect(match, `${line.client}`).toBeDefined();
        expect(match?.product).toBe(line.product);
        expect(match?.projectName).toBe(line.projectName);
        expect(match?.frequency).toBe(line.frequency);
        expect(match?.startDate).toBe(line.startDate);
        expect(match?.values).toEqual(line.values);
      }
      const ps = imported.content.ps.filter((p) => p.scenarioKey === scenarioKey);
      expect(ps.map((p) => [p.month, p.amount, p.projectName]).sort()).toEqual([
        ["2026-02", "4000.00", "Migration"],
        ["2026-11", "1500.00", "Migration"],
      ]);
    }
  });

  it("conserve les libellés reconnus de la v6 à trois scénarios (High - Sales / Mid - Board / Low - Cash)", async () => {
    const base = synthetic();
    const data = synthetic({
      scenarios: [
        { id: "bc", code: "BC", label: "High - Sales", position: 0 },
        { id: "sf", code: "MC", label: "Mid - Board", position: 1 },
        { id: "wc", code: "WC", label: "Low - Cash", position: 2 },
      ],
      lines: [
        ...base.lines.filter((l) => l.scenarioId === "bc"),
        ...base.lines.filter((l) => l.scenarioId === "sf"),
        ...base.lines
          .filter((l) => l.scenarioId === "bc")
          .map((l) => ({ ...l, id: `${l.id}-w`, scenarioId: "wc" })),
      ],
      ps: [],
    });
    const book = await exportMrr(data);
    expect(book.worksheets.map((s) => s.name)).toEqual([
      "Summary",
      "High - Sales",
      "Mid - Board",
      "Low - Cash",
    ]);
    expect(exportWarnings(data)).toEqual([]);
    const imported = await parseMrrWorkbook(await buffer(data), exportFileName(data));
    expect(imported.content.scenarios.map((s) => [s.code, s.label])).toEqual([
      ["BC", "High - Sales"],
      ["MC", "Mid - Board"],
      ["WC", "Low - Cash"],
    ]);
  });

  it("signale les scénarios au nom libre que la Base de facturation ne reconnaît pas", async () => {
    const data = synthetic({
      scenarios: [
        { id: "bc", code: "BC", label: "Board - Forecast", position: 0 },
        { id: "sf", code: "OPT", label: "Hypothèse optimiste", position: 1 },
      ],
    });
    expect(exportWarnings(data).join(" ")).toContain("Hypothèse optimiste");
    // Le module, lui, relit ce scénario libre avec un code dérivé du nom de la feuille.
    const imported = await parseMrrWorkbook(await buffer(data), "libre.xlsx", { closing: "2026-09" });
    expect(imported.content.scenarios.map((s) => s.label)).toEqual([
      "Board - Forecast",
      "Hypothèse optimiste",
    ]);
    expect(imported.content.scenarios[1].code).toBe("HYPOTHESE-OP");
    expect(imported.content.lines.filter((l) => l.scenarioKey === "HYPOTHESE-OP")).toHaveLength(3);
  });
});
