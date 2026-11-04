import { describe, expect, it } from "vitest";
import { combineStatus, previousClosing } from "./section-helpers";

describe("section-helpers", () => {
  it("reprend la clôture précédente la plus récente, strictement avant le mois", () => {
    expect(previousClosing(["2026-08", "2026-10", "2026-09"], "2026-11")).toBe("2026-10");
    expect(previousClosing(["2026-08", "2026-10"], "2026-10")).toBe("2026-08");
    expect(previousClosing(["2026-10"], "2026-10")).toBeNull();
  });

  it("l'état d'enregistrement le plus préoccupant l'emporte", () => {
    expect(combineStatus("saved", "idle")).toBe("saved");
    expect(combineStatus("pending", "saving")).toBe("saving");
    expect(combineStatus("saved", "error")).toBe("error");
    expect(combineStatus("idle", "idle")).toBe("idle");
  });
});
