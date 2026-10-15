import "server-only";
import {
  encodePath,
  GRAPH_API,
  type MicrosoftTransport,
  safeDecode,
} from "@/lib/integrations/microsoft/graph";
import { GRAPH_RESOURCE, POWERBI_RESOURCE } from "@/lib/integrations/microsoft/token";
import { daxString, POWERBI_API, parseExecuteQueries } from "@/lib/integrations/powerbi/client";
import type { PublishedRow } from "./types";

/**
 * Client SharePoint (Graph) et Power BI de la publication des dates attendues
 * (port de `CloudClient`, `overdue_cloud.py`). Aucune écriture Pennylane.
 */

export const MAX_FILE = 50 * 1024 * 1024;

export type CloudConfig = {
  workspaceId: string;
  datasetId: string;
  companyId: string;
  /** URL SharePoint de Revenue.xlsx ; vide = découverte dans les sources du modèle. */
  sourceUrl?: string;
  sheet: string;
  verifyTable: string;
};

export type DriveItem = { id: string; eTag?: string; size?: number; lastModifiedDateTime?: string };
export type SourceItem = { url: string; driveId: string; item: DriveItem };

/** Opérations utilisées par la publication (le client réel ou un double de test). */
export interface CloudOps {
  readonly config: CloudConfig;
  source(): Promise<SourceItem>;
  download(driveId: string, item: DriveItem): Promise<Uint8Array>;
  item(driveId: string, itemId: string): Promise<DriveItem>;
  upload(plan: { driveId: string; itemId: string; etag: string; content: Uint8Array }): Promise<DriveItem>;
  startRefresh(): Promise<string>;
  refreshStatus(requestId: string): Promise<string>;
  verify(rows: PublishedRow[]): Promise<true>;
}

type Init = { headers?: Record<string, string>; json?: unknown; body?: BodyInit; timeoutMs?: number };

const normalizeUrl = (url: string) => safeDecode(url).replace(/\/+$/, "").toLowerCase();

export class OverdueCloudClient implements CloudOps {
  constructor(
    readonly config: CloudConfig,
    private readonly transport: MicrosoftTransport,
  ) {}

  private get datasetPath() {
    return `${POWERBI_API}/groups/${this.config.workspaceId}/datasets/${this.config.datasetId}`;
  }

  async request(method: string, url: string, resource: string | null, init: Init = {}): Promise<Response> {
    const headers = { ...init.headers };
    let body = init.body;
    if (init.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(init.json);
    }
    const response = await this.transport(url, {
      method,
      headers,
      body,
      resource,
      redirect: "manual",
      timeoutMs: init.timeoutMs,
    });
    if (response.status >= 400) {
      if (response.status === 412) {
        throw new Error("Le fichier SharePoint a changé depuis l’aperçu. Refaire la comparaison.");
      }
      throw new Error(
        `Appel Microsoft refusé (HTTP ${response.status}). Vérifier droits, verrouillage et disponibilité.`,
      );
    }
    return response;
  }

  graph(method: string, path: string, init?: Init) {
    return this.request(method, `${GRAPH_API}${path}`, GRAPH_RESOURCE, init);
  }

  powerbi(method: string, path: string, init?: Init) {
    return this.request(method, `${this.datasetPath}${path}`, POWERBI_RESOURCE, init);
  }

  private async json<T>(response: Promise<Response>): Promise<T> {
    return (await (await response).json()) as T;
  }

  /** Classeur Revenue.xlsx déclaré comme source du modèle Power BI, résolu dans SharePoint. */
  async source(): Promise<SourceItem> {
    const sources =
      (
        await this.json<{ value?: { connectionDetails?: { url?: string } }[] }>(
          this.powerbi("GET", "/datasources"),
        )
      ).value ?? [];
    const urls = sources.map((s) => s.connectionDetails?.url ?? "");
    let url = this.config.sourceUrl?.trim() ?? "";
    if (!url) {
      const candidates = [
        ...new Set(
          urls.filter((u) => {
            try {
              return safeDecode(new URL(u).pathname).split("/").pop()?.toLowerCase() === "revenue.xlsx";
            } catch {
              return false;
            }
          }),
        ),
      ];
      if (candidates.length !== 1) {
        throw new Error("Source Revenue.xlsx absente ou ambiguë : renseigner OVERDUE_SHAREPOINT_SOURCE_URL.");
      }
      url = candidates[0];
    }
    if (!urls.map(normalizeUrl).includes(normalizeUrl(url))) {
      throw new Error("Le fichier configuré ne figure pas dans les sources du modèle Power BI.");
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("URL SharePoint HTTPS directe attendue.");
    }
    const path = safeDecode(parsed.pathname);
    const parts = path.replace(/^\/+|\/+$/g, "").split("/");
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(".sharepoint.com") || parsed.search) {
      throw new Error("URL SharePoint HTTPS directe attendue.");
    }
    if (parts.length < 4 || !["sites", "teams"].includes(parts[0])) {
      throw new Error("Chemin de site SharePoint non pris en charge.");
    }
    const site = await this.json<{ id: string }>(
      this.graph("GET", `/sites/${parsed.hostname}:/${encodePath(parts.slice(0, 2).join("/"))}`),
    );
    const drives: { id: string; webUrl?: string }[] = [];
    let endpoint: string | null = `/sites/${encodeURIComponent(site.id)}/drives`;
    const visited = new Set<string>();
    while (endpoint) {
      if (visited.has(endpoint)) throw new Error("Pagination Graph répétée.");
      visited.add(endpoint);
      const payload: { value?: { id: string; webUrl?: string }[]; "@odata.nextLink"?: string } =
        await this.json(this.graph("GET", endpoint));
      drives.push(...(payload.value ?? []));
      const next = payload["@odata.nextLink"];
      if (next && !next.startsWith(`${GRAPH_API}/`)) throw new Error("Pagination Graph inattendue.");
      endpoint = next ? next.slice(GRAPH_API.length) : null;
    }
    const matches = drives.filter(
      (d) => d.webUrl && normalizeUrl(url).startsWith(`${normalizeUrl(d.webUrl)}/`),
    );
    if (matches.length !== 1) throw new Error("Bibliothèque SharePoint absente ou ambiguë.");
    const drive = matches[0];
    const drivePath = safeDecode(new URL(drive.webUrl as string).pathname).replace(/\/+$/, "");
    const relative = path.slice(drivePath.length + 1);
    const item = await this.json<DriveItem>(
      this.graph("GET", `/drives/${encodeURIComponent(drive.id)}/root:/${encodePath(relative)}`),
    );
    if ((item.size ?? 0) > MAX_FILE || !item.eTag) {
      throw new Error("Fichier trop volumineux ou version SharePoint absente.");
    }
    return { url, driveId: drive.id, item };
  }

  private itemPath(driveId: string, itemId: string) {
    return `/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`;
  }

  async item(driveId: string, itemId: string): Promise<DriveItem> {
    return this.json<DriveItem>(this.graph("GET", this.itemPath(driveId, itemId)));
  }

  async download(driveId: string, item: DriveItem): Promise<Uint8Array> {
    let response = await this.graph("GET", `${this.itemPath(driveId, item.id)}/content`, {
      timeoutMs: 180_000,
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("Location") ?? "";
      if (!location.startsWith("https://")) throw new Error("Redirection non sécurisée.");
      // URL préauthentifiée : aucun jeton Graph n'est transmis.
      response = await this.request("GET", location, null, { timeoutMs: 180_000 });
    }
    const content = new Uint8Array(await response.arrayBuffer());
    if (content.byteLength > MAX_FILE) throw new Error("Fichier trop volumineux.");
    return content;
  }

  async upload(plan: {
    driveId: string;
    itemId: string;
    etag: string;
    content: Uint8Array;
  }): Promise<DriveItem> {
    const session = await this.json<{ uploadUrl?: string }>(
      this.graph("POST", `${this.itemPath(plan.driveId, plan.itemId)}/createUploadSession`, {
        headers: { "If-Match": plan.etag },
        json: { item: { "@microsoft.graph.conflictBehavior": "replace" } },
      }),
    );
    const url = session.uploadUrl ?? "";
    if (!url.startsWith("https://")) throw new Error("URL de transfert non sécurisée.");
    const size = plan.content.byteLength;
    if (size > MAX_FILE) throw new Error("Classeur modifié trop volumineux.");
    // Un seul segment (≤ 60 Mio accepté par Graph) ; la longueur est posée par fetch.
    const response = await this.request("PUT", url, null, {
      body: plan.content as unknown as BodyInit,
      headers: { "Content-Range": `bytes 0-${size - 1}/${size}` },
      timeoutMs: 180_000,
    });
    if (response.status !== 200 && response.status !== 201) {
      throw new Error("Transfert SharePoint non finalisé ; vérifier avant de relancer.");
    }
    return (await response.json()) as DriveItem;
  }

  async startRefresh(): Promise<string> {
    const response = await this.powerbi("POST", "/refreshes", { json: {} });
    if (response.status !== 202) throw new Error("Actualisation non acceptée.");
    const location = response.headers.get("Location") ?? "";
    const requestId = location
      ? (location.replace(/\/+$/, "").split("/").pop() ?? "")
      : response.headers.get("x-ms-request-id");
    if (!requestId)
      throw new Error("Actualisation demandée, mais identifiant absent : vérifier Power BI Service.");
    return requestId;
  }

  async refreshStatus(requestId: string): Promise<string> {
    const history =
      (
        await this.json<{ value?: { requestId?: string; status?: string }[] }>(
          this.powerbi("GET", "/refreshes?$top=60"),
        )
      ).value ?? [];
    const found = history.find((r) => String(r.requestId) === requestId);
    return found ? (found.status ?? "Unknown") : "Unknown";
  }

  /** Relit les dates dans le modèle, par lots de 50 clés. */
  async verify(rows: PublishedRow[]): Promise<true> {
    const table = `'${this.config.verifyTable.replaceAll("'", "''")}'`;
    for (let start = 0; start < rows.length; start += 50) {
      const batch = rows.slice(start, start + 50);
      const keys = batch.map((r) => `(${daxString(r.invoiceNumber)},${daxString(r.lineId)})`).join(",");
      const query = `EVALUATE SELECTCOLUMNS(FILTER(${table}, (${table}[Invoice ID] & "", ${table}[Invoice Line ID] & "") IN {${keys}}), "Invoice", ${table}[Invoice ID] & "", "Line", ${table}[Invoice Line ID] & "", "Expected", FORMAT(${table}[Date payment expected], "yyyy-MM-dd"))`;
      const payload = await this.json(
        this.powerbi("POST", "/executeQueries", { json: { queries: [{ query }] } }),
      );
      let found: Record<string, unknown>[];
      try {
        found = parseExecuteQueries(payload);
      } catch {
        throw new Error("Vérification DAX incomplète.");
      }
      const observed = new Map<string, Set<unknown>>();
      for (const row of found) {
        const key = `${String(row.Invoice)}\u0000${String(row.Line)}`;
        const values = observed.get(key) ?? new Set<unknown>();
        values.add(row.Expected ?? null);
        observed.set(key, values);
      }
      for (const row of batch) {
        const values = observed.get(`${row.invoiceNumber}\u0000${row.lineId}`);
        if (!values || values.size !== 1 || !values.has(row.expectedDate)) {
          throw new Error(
            `Date non confirmée dans Power BI pour ${row.invoiceNumber} / ${row.lineId}. Vérifier la jointure Power Query.`,
          );
        }
      }
    }
    return true;
  }
}
