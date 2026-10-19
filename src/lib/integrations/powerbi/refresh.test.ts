import { describe, expect, it, vi } from "vitest";
import type { PowerBiConfig } from "@/lib/server/env";
import {
  classifyRefreshError,
  mapRefreshStatus,
  refreshStatus,
  safeServiceException,
  triggerRefresh,
} from "./refresh";

const config: PowerBiConfig = {
  tenantId: "t",
  clientId: "c",
  clientSecret: "s",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  datasetId: undefined,
} as PowerBiConfig;
const datasetId = "22222222-2222-4222-8222-222222222222";

function deps(response: Response) {
  const fetcher = vi.fn().mockResolvedValue(response);
  return { fetcher, deps: { config, datasetId, fetcher } };
}

describe("actualisation Power BI (fetch simulé)", () => {
  it("202 : renvoie l'identifiant de requête et envoie le bon appel", async () => {
    const { fetcher, deps: d } = deps(new Response(null, { status: 202, headers: { RequestId: "req-1" } }));
    const result = await triggerRefresh(d);
    expect(result).toEqual({ ok: true, requestId: "req-1", simulated: false });
    const [, path, init] = fetcher.mock.calls[0];
    expect(path).toBe(`/groups/${config.workspaceId}/datasets/${datasetId}/refreshes`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ notifyOption: "NoNotification" });
  });

  it("403 : droits d'écriture manquants", async () => {
    const result = await triggerRefresh(deps(new Response("{}", { status: 403 })).deps);
    expect(result).toMatchObject({ ok: false, code: "FORBIDDEN", status: 403 });
  });

  it("409 et 400 « déjà en cours » : IN_PROGRESS", async () => {
    expect(await triggerRefresh(deps(new Response("", { status: 409 })).deps)).toMatchObject({
      code: "IN_PROGRESS",
    });
    const body = JSON.stringify({
      error: { code: "InvalidRequest", message: "Refresh is already in progress" },
    });
    expect(await triggerRefresh(deps(new Response(body, { status: 400 })).deps)).toMatchObject({
      code: "IN_PROGRESS",
      detail: "InvalidRequest : Refresh is already in progress",
    });
  });

  it("quota et jeu de données non actualisable", async () => {
    expect(classifyRefreshError(429, "")).toBe("QUOTA");
    expect(classifyRefreshError(400, "Exceeded the limit of refreshes per day")).toBe("QUOTA");
    expect(classifyRefreshError(400, "Dataset is not refreshable")).toBe("NOT_REFRESHABLE");
    expect(classifyRefreshError(404, "")).toBe("NOT_FOUND");
    expect(classifyRefreshError(401, "")).toBe("UNAUTHORIZED");
  });

  it("non configuré et réseau", async () => {
    expect(await triggerRefresh({ config: null })).toMatchObject({ ok: false, code: "NOT_CONFIGURED" });
    const fetcher = vi.fn().mockRejectedValue(new Error("boom"));
    expect(await triggerRefresh({ config, datasetId, fetcher })).toMatchObject({ code: "NETWORK" });
  });

  it("statuts : Unknown = en cours, Failed avec détail nettoyé", async () => {
    expect(mapRefreshStatus("Unknown")).toBe("inProgress");
    expect(mapRefreshStatus("Completed")).toBe("completed");
    expect(mapRefreshStatus("Failed")).toBe("failed");
    expect(mapRefreshStatus("Disabled")).toBe("disabled");
    expect(mapRefreshStatus("Cancelled")).toBe("cancelled");
    const exception = JSON.stringify({
      errorCode: "ModelRefresh_ShortMessage_ProcessingError",
      errorDescription: "Server=db.neon.tech; password=hunter2 at https://x.y/z?token=1",
    });
    const safe = safeServiceException(exception);
    expect(safe).not.toContain("hunter2");
    expect(safe).not.toContain("https://");
    const { deps: d } = deps(
      new Response(
        JSON.stringify({
          value: [
            {
              requestId: "a",
              status: "Failed",
              startTime: "s",
              endTime: "e",
              serviceExceptionJson: exception,
            },
            { requestId: "b", status: "Completed", startTime: "s", endTime: "e" },
          ],
        }),
        { status: 200 },
      ),
    );
    const status = await refreshStatus(d);
    expect(status).toMatchObject({ ok: true, latest: { requestId: "a", state: "failed" } });
    if (status.ok) expect(status.recent).toHaveLength(2);
  });

  it("statut en cours sans fin", async () => {
    const { fetcher, deps: d } = deps(
      new Response(JSON.stringify({ value: [{ requestId: "x", status: "Unknown", startTime: "s" }] }), {
        status: 200,
      }),
    );
    const status = await refreshStatus(d);
    expect(status).toMatchObject({ ok: true, latest: { state: "inProgress", endTime: null } });
    expect(fetcher.mock.calls[0][1]).toContain("refreshes?$top=5");
  });
});
