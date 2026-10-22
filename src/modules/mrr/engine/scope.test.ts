import { describe, expect, it } from "vitest";
import type { EditRequest } from "./edit";
import type { MrrLine } from "./model";
import { mergePatches, retargetRequest } from "./scope";

const line = (id: string, scenarioId: string, client: string, product = "Licence"): MrrLine => ({
  id,
  scenarioId,
  client,
  projectCode: `P-${client}`,
  product,
  frequency: "Monthly",
  vatPercent: "20",
  origin: "manual",
  position: 0,
  values: {},
});

const source = [line("a1", "s1", "Acme"), line("d1", "s1", "Delta")];
const target = [line("a2", "s2", "ACME ")];

const movement = (lineId: string, action: "add" | "modify"): EditRequest => ({
  kind: "movement",
  action,
  type: "Upsell",
  lineId,
  month: "2026-08",
  amount: "100",
  scope: "future",
});

describe("portée d'une modification : traduction vers un autre scénario", () => {
  it("retrouve la ligne de même identité (casse et espaces ignorés)", () => {
    const mapped = retargetRequest(movement("a1", "add"), source, target);
    expect(mapped).toMatchObject({ kind: "movement", lineId: "a2" });
  });

  it("crée la ligne absente pour un ajout ou un niveau, pas pour une modification", () => {
    const add = retargetRequest(movement("d1", "add"), source, target);
    expect(add).toMatchObject({ lineId: null, newLine: { client: "Delta", projectCode: "P-Delta" } });
    expect(retargetRequest(movement("d1", "modify"), source, target)).toBeNull();
    const level: EditRequest = { kind: "level", lineId: "d1", month: "2026-08", value: "5", scope: "future" };
    expect(retargetRequest(level, source, target)).toMatchObject({ lineId: null });
  });

  it("attributs et suppression : ignorés si la ligne n'existe pas dans le scénario", () => {
    expect(retargetRequest({ kind: "delete-line", lineId: "d1" }, source, target)).toBeNull();
    expect(retargetRequest({ kind: "delete-line", lineId: "a1" }, source, target)).toEqual({
      kind: "delete-line",
      lineId: "a2",
    });
  });

  it("fusionne les patchs de plusieurs scénarios", () => {
    const merged = mergePatches([
      { values: [{ lineId: "a", month: "2026-08", amount: "1" }], lines: { delete: ["x"] } },
      { values: [{ lineId: "b", month: "2026-08", amount: "2" }], lines: { delete: ["y"] } },
      {},
    ]);
    expect(merged.values).toHaveLength(2);
    expect(merged.lines?.delete).toEqual(["x", "y"]);
  });
});
