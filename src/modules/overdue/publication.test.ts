import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { toNumber } from "@/lib/core/money";
import { createTestDb } from "@/lib/db/testing";
import type { MicrosoftRequestInit } from "@/lib/integrations/microsoft/graph";
import { type CloudConfig, type CloudOps, OverdueCloudClient } from "./cloud-client";
import {
  checkPublication,
  loadPublication,
  preparePublication,
  publicationScope,
  publish,
} from "./publication";
import { allDates, snapshot } from "./test-fixtures";
import type { OverdueLine } from "./types";
import { FIELDS } from "./workbook-merge";

// Port de legacy/tests/test_overdue_cloud.py (publication, Graph et Power BI simulés).

const CONFIG: CloudConfig = {
  workspaceId: "w",
  datasetId: "d",
  companyId: "1",
  sheet: "overdue_invoices",
  verifyTable: "Fact_Revenue",
};

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

async function fixture() {
  const s = await snapshot();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("overdue_invoices");
  ws.addRow([...FIELDS]);
  for (const r of s.rows) {
    ws.addRow([
      r.invoiceNumber,
      r.lineId,
      toNumber(r.amountInclVat),
      toNumber(r.baseAmountExVat),
      utc(r.invoiceDate),
      utc(r.dueDate),
      r.customer,
      utc(r.expectedDate),
    ]);
  }
  return { s, data: new Uint8Array(await wb.xlsx.writeBuffer()) };
}

function fakeClient(data: Uint8Array) {
  const client = {
    config: CONFIG,
    source: vi.fn(async () => ({
      url: "https://example.sharepoint.com/Revenue.xlsx",
      driveId: "drive",
      item: { id: "file", eTag: "v1", lastModifiedDateTime: "2026-10-01T08:00:00Z" },
    })),
    download: vi.fn(async () => data),
    item: vi.fn(async () => ({ id: "file", eTag: "v1" })),
    upload: vi.fn(async () => ({ id: "file", eTag: "v2" })),
    startRefresh: vi.fn(async () => "r1"),
    refreshStatus: vi.fn(async () => "Completed"),
    verify: vi.fn(async () => true as const),
  } satisfies CloudOps;
  return client;
}

describe("publication SharePoint / Power BI", () => {
  it("publie, actualise, vérifie et conserve un état de reprise", async () => {
    const db = await createTestDb();
    const { s, data } = await fixture();
    const client = fakeClient(data);
    const edited = allDates(s.rows, "2028-01-01");
    const plan = await preparePublication(client, s.rows, edited, "1");
    expect(plan.counts).toEqual({ added_rows: 0, updated_rows: 2, unchanged_rows: 0 });
    expect(client.upload).not.toHaveBeenCalled();

    const state = await publish(db, client, plan, "a@opencell.com");
    expect(state.status).toBe("refresh_pending");
    expect(state.previousEtag).toBe("v1");
    expect(state.newEtag).toBe("v2");
    expect(client.upload).toHaveBeenCalledTimes(1);
    expect((await checkPublication(db, client)).status).toBe("verified");
    expect(client.verify).toHaveBeenCalledTimes(1);

    client.startRefresh.mockRejectedValueOnce(new Error("refus"));
    await expect(publish(db, client, plan, "a@opencell.com")).rejects.toThrow("refus");
    expect((await loadPublication(db, publicationScope(CONFIG)))?.status).toBe("source_saved");

    client.upload.mockRejectedValueOnce(new Error("Source modifiée"));
    client.startRefresh.mockClear();
    await expect(publish(db, client, plan, "a@opencell.com")).rejects.toThrow("Source modifiée");
    expect(client.startRefresh).not.toHaveBeenCalled();
    expect((await loadPublication(db, publicationScope(CONFIG)))?.status).toBe("upload_started");
  });

  it("source modifiée pendant la lecture ; aucune écriture sans changement", async () => {
    const db = await createTestDb();
    const { s, data } = await fixture();
    const client = fakeClient(data);
    client.item.mockResolvedValueOnce({ id: "file", eTag: "v2" });
    await expect(preparePublication(client, s.rows, s.rows, "1")).rejects.toThrow(/modifiée/);
    const plan = await preparePublication(client, s.rows, s.rows, "1");
    const state = await publish(db, client, plan, "a@opencell.com");
    expect(client.upload).not.toHaveBeenCalled();
    expect(state.status).toBe("verified");
  });

  it("refuse une autre société et une grille vide", async () => {
    const { s, data } = await fixture();
    const client = fakeClient(data);
    await expect(preparePublication(client, s.rows, s.rows, "2")).rejects.toThrow(/Société/);
    await expect(preparePublication(client, [], [], "1")).rejects.toThrow(/Aucune ligne/);
  });

  it("verrou : une seule publication à la fois ; actualisation précédente en cours", async () => {
    const db = await createTestDb();
    const { s, data } = await fixture();
    const client = fakeClient(data);
    const plan = await preparePublication(client, s.rows, allDates(s.rows, "2028-01-01"), "1");
    let release: () => void = () => {};
    client.upload.mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve({ id: "file", eTag: "v2" }))),
    );
    const first = publish(db, client, plan, "a@opencell.com");
    await vi.waitFor(() => expect(client.upload).toHaveBeenCalled());
    await expect(publish(db, client, plan, "b@opencell.com")).rejects.toThrow("Publication déjà en cours.");
    release();
    expect((await first).status).toBe("refresh_pending");
    client.refreshStatus.mockResolvedValueOnce("Unknown");
    await expect(publish(db, client, plan, "a@opencell.com")).rejects.toThrow(/encore en cours/);
  });

  it("une actualisation en échec n'est jamais présentée comme réussie", async () => {
    const db = await createTestDb();
    const { s, data } = await fixture();
    const client = fakeClient(data);
    await expect(checkPublication(db, client)).rejects.toThrow(/Aucune publication/);
    await publish(
      db,
      client,
      await preparePublication(client, s.rows, allDates(s.rows, "2028-01-01"), "1"),
      "a",
    );
    client.refreshStatus.mockResolvedValue("Failed");
    expect((await checkPublication(db, client)).status).toBe("refresh_failed");
    expect(client.verify).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------- Client HTTP

type Call = { url: string; init: MicrosoftRequestInit };

function transport(handler: (url: string, init: MicrosoftRequestInit) => Response) {
  const calls: Call[] = [];
  const fn = async (url: string, init: MicrosoftRequestInit) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fn, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

describe("client Graph / Power BI", () => {
  it("envoi : If-Match sur la session, aucun jeton sur l'URL de transfert, Content-Range", async () => {
    const t = transport((url) =>
      url.includes("createUploadSession")
        ? json({ uploadUrl: "https://example.sharepoint.com/upload" })
        : json({ id: "item", eTag: "v2" }),
    );
    const client = new OverdueCloudClient(CONFIG, t.fn);
    await client.upload({ driveId: "drive", itemId: "item", etag: "v1", content: new Uint8Array([1, 2, 3]) });
    const [session, put] = t.calls;
    expect(new Headers(session.init.headers).get("If-Match")).toBe("v1");
    expect(session.init.resource).toBe("https://graph.microsoft.com");
    expect(put.url).toBe("https://example.sharepoint.com/upload");
    expect(put.init.resource).toBeNull();
    expect(new Headers(put.init.headers).get("Content-Range")).toBe("bytes 0-2/3");
  });

  it("statut d'actualisation : identifiant exact ; vérification : dates différentes refusées", async () => {
    let client = new OverdueCloudClient(
      CONFIG,
      transport(() => json({ value: [{ requestId: "other", status: "Completed" }] })).fn,
    );
    expect(await client.refreshStatus("wanted")).toBe("Unknown");
    client = new OverdueCloudClient(
      CONFIG,
      transport(() =>
        json({
          results: [
            { tables: [{ rows: [{ "[Invoice]": "OPEN-1", "[Line]": "10", "[Expected]": "2027-01-01" }] }] },
          ],
        }),
      ).fn,
    );
    await expect(
      client.verify([{ invoiceNumber: "OPEN-1", lineId: "10", expectedDate: "2028-01-01" }]),
    ).rejects.toThrow(/non confirmée/);
    const ok = new OverdueCloudClient(
      CONFIG,
      transport(() =>
        json({
          results: [
            { tables: [{ rows: [{ "[Invoice]": "OPEN-1", "[Line]": "10", "[Expected]": "2028-01-01" }] }] },
          ],
        }),
      ).fn,
    );
    expect(await ok.verify([{ invoiceNumber: "OPEN-1", lineId: "10", expectedDate: "2028-01-01" }])).toBe(
      true,
    );
  });

  it("droits refusés et fichier modifié depuis l'aperçu", async () => {
    const denied = new OverdueCloudClient(CONFIG, transport(() => new Response("", { status: 403 })).fn);
    await expect(denied.graph("GET", "/sites/site")).rejects.toThrow(/403/);
    const changed = new OverdueCloudClient(CONFIG, transport(() => new Response("", { status: 412 })).fn);
    await expect(changed.graph("POST", "/x")).rejects.toThrow(/a changé depuis l’aperçu/);
  });

  it("actualisation : 202 obligatoire, identifiant tiré de Location", async () => {
    const accepted = new OverdueCloudClient(
      CONFIG,
      transport(
        () => new Response(null, { status: 202, headers: { Location: "https://api/refreshes/abc-123" } }),
      ).fn,
    );
    expect(await accepted.startRefresh()).toBe("abc-123");
    const refused = new OverdueCloudClient(CONFIG, transport(() => new Response(null, { status: 200 })).fn);
    await expect(refused.startRefresh()).rejects.toThrow(/non acceptée/);
  });

  it("découvre Revenue.xlsx, la bibliothèque et l'élément SharePoint", async () => {
    const fileUrl = "https://opencell.sharepoint.com/sites/Finance/Shared%20Documents/Reporting/Revenue.xlsx";
    const t = transport((url) => {
      if (url.endsWith("/datasources")) {
        return json({
          value: [
            { connectionDetails: { url: fileUrl } },
            { connectionDetails: { url: "https://x/other.xlsx" } },
          ],
        });
      }
      if (url.includes("/sites/opencell.sharepoint.com:/sites/Finance")) return json({ id: "site,1,2" });
      if (url.endsWith("/sites/site%2C1%2C2/drives")) {
        return json({
          value: [
            { id: "d1", webUrl: "https://opencell.sharepoint.com/sites/Finance/Shared%20Documents" },
            { id: "d2", webUrl: "https://opencell.sharepoint.com/sites/Finance/Archives" },
          ],
        });
      }
      if (url.includes("/drives/d1/root:/Reporting/Revenue.xlsx")) {
        return json({ id: "item", eTag: '"{ABC},12"', size: 1000 });
      }
      return new Response("", { status: 404 });
    });
    const client = new OverdueCloudClient(CONFIG, t.fn);
    const source = await client.source();
    expect(source).toMatchObject({ url: fileUrl, driveId: "d1", item: { id: "item", eTag: '"{ABC},12"' } });

    const unknown = new OverdueCloudClient(
      { ...CONFIG, sourceUrl: "https://opencell.sharepoint.com/x.xlsx" },
      t.fn,
    );
    await expect(unknown.source()).rejects.toThrow(/ne figure pas/);
  });

  it("téléchargement : redirection HTTPS préauthentifiée sans jeton", async () => {
    const t = transport((url) =>
      url.endsWith("/content")
        ? new Response(null, { status: 302, headers: { Location: "https://download.sharepoint.com/f" } })
        : new Response(new Uint8Array([9, 8]), { status: 200 }),
    );
    const content = await new OverdueCloudClient(CONFIG, t.fn).download("drive", { id: "item" });
    expect([...content]).toEqual([9, 8]);
    expect(t.calls[1].init.resource).toBeNull();
    const insecure = transport(
      () => new Response(null, { status: 302, headers: { Location: "http://x/f" } }),
    );
    await expect(new OverdueCloudClient(CONFIG, insecure.fn).download("d", { id: "i" })).rejects.toThrow(
      /non sécurisée/,
    );
  });
});

// Garde : la sortie Excel reste un zip valide après publication simulée.
it("le classeur publié reste lisible", async () => {
  const { s, data } = await fixture();
  const plan = await preparePublication(
    fakeClient(data),
    s.rows,
    allDates(s.rows, "2028-01-01") as OverdueLine[],
    "1",
  );
  await expect(JSZip.loadAsync(plan.content)).resolves.toBeTruthy();
});
