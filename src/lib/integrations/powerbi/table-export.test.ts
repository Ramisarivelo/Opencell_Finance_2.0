import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { type DaxRow, PowerBiAccessError } from "./client";
import {
  choosePartitionColumn,
  type Execute,
  fetchPartitionRows,
  isExportTable,
  type Partition,
  planTableExport,
} from "./table-export";

const SAMPLE: DaxRow = { "Long code": "SU-ACME-01", Period: "2026-01-01T00:00:00", MRR: 10 };

describe("export des tables Power BI", () => {
  it("n'accepte que les tables de la liste blanche", () => {
    expect(isExportTable("fact_revenue")).toBe(true);
    expect(isExportTable("fact_revenue_monthly")).toBe(true);
    expect(isExportTable("Fact_Revenue")).toBe(false);
    expect(isExportTable("toString")).toBe(false);
  });

  it("choisit Long code, sinon la première colonne texte", () => {
    expect(choosePartitionColumn(SAMPLE)).toBe("Long code");
    expect(choosePartitionColumn({ n: 1, label: "a", other: "b" })).toBe("label");
    expect(choosePartitionColumn({ n: 1, m: 2 })).toBeNull();
  });

  it("exporte une petite table en une seule partition", async () => {
    const queries: string[] = [];
    const run: Execute = async (query) => {
      queries.push(query);
      if (query.includes("TOPN")) return [SAMPLE];
      return [{ n: 120 }];
    };
    const plan = await planTableExport(run, "fact_revenue_monthly");
    expect(plan).toEqual({
      columns: ["Long code", "Period", "MRR"],
      rowCount: 120,
      partitionColumn: "Long code",
      partitions: [{ kind: "all" }],
    });
    expect(queries[0]).toContain("'Fact_Revenue_Monthly'");
  });

  it("découpe par préfixe quand la table dépasse les limites Power BI", async () => {
    const run: Execute = async (query) => {
      if (query.includes("TOPN")) return [SAMPLE];
      if (query.includes("COUNTROWS")) return [{ n: 250_000 }];
      return [{ p: "S" }, { p: "A" }];
    };
    const plan = await planTableExport(run, "fact_revenue");
    expect(plan.partitionColumn).toBe("Long code");
    expect(plan.partitions).toEqual([
      { kind: "prefix", value: "S" },
      { kind: "prefix", value: "A" },
    ]);
  });

  it("redécoupe une partition trop grosse et garde les codes vides", async () => {
    const big = Array.from({ length: 99_000 }, () => ({ a: 1 }));
    const run: Execute = async (query) => {
      if (query.includes("DISTINCT")) return [{ p: "SU" }, { p: "" }];
      if (query.includes("ISBLANK")) return [{ "Long code": "", MRR: 1 }];
      if (query.includes(`LEFT('Fact_Revenue'[Long code], 2) = "SU"`)) return [{ "Long code": "SU", MRR: 2 }];
      return big;
    };
    const partition: Partition = { kind: "prefix", value: "S" };
    const rows = await fetchPartitionRows(run, "fact_revenue", ["Long code", "MRR"], "Long code", partition);
    expect(rows.map((r) => r.MRR)).toEqual([2, 1]);
  });

  it("redécoupe toute la table quand Power BI renvoie une erreur malgré un comptage sous les limites", async () => {
    const run: Execute = async (query) => {
      if (query === "EVALUATE 'Fact_Revenue'") throw new Error("Résultat Power BI incomplet ou tronqué.");
      if (query.includes("DISTINCT")) return [{ p: "S" }, { p: "P" }];
      if (query.includes(`= "S"`)) return [{ "Long code": "SU-1", MRR: 1 }];
      if (query.includes(`= "P"`)) return [{ "Long code": "PS-1", MRR: 2 }];
      return [];
    };
    const rows = await fetchPartitionRows(run, "fact_revenue", ["Long code", "MRR"], "Long code", {
      kind: "all",
    });
    expect(rows.map((r) => r.MRR)).toEqual([1, 2]);
  });

  it("ne redécoupe pas après un refus d'accès : l'erreur claire remonte", async () => {
    const queries: string[] = [];
    const run: Execute = async (query) => {
      queries.push(query);
      throw new PowerBiAccessError("Power BI HTTP 403 : droits insuffisants.");
    };
    await expect(
      fetchPartitionRows(run, "fact_revenue", ["Long code"], "Long code", { kind: "all" }),
    ).rejects.toThrow("HTTP 403");
    expect(queries).toHaveLength(1);
  });
});
