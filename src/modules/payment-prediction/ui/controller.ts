/** Explicit user mutations and bounded GET polling. No model code or source data. */
import { z } from "zod";
import { closingDate, terminal, type UiJob, UiJobSchema, type WorkspaceAccess } from "./model";
export type WorkspaceState = {
  job: UiJob | null;
  busy: "launch" | "upload" | "read" | "cancel" | null;
  error: string | null;
  stale: boolean;
  pollingStopped: boolean;
};
export const EMPTY_STATE: WorkspaceState = {
  job: null,
  busy: null,
  error: null,
  stale: false,
  pollingStopped: false,
};
export class UiRequestError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
export class PredictionController {
  private value: WorkspaceState = { ...EMPTY_STATE };
  private listeners = new Set<(value: WorkspaceState) => void>();
  private aborter: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private epoch = 0;
  private failures = 0;
  private disposed = false;
  constructor(
    private access: WorkspaceAccess,
    private fetcher: typeof fetch = fetch,
  ) {}
  snapshot() {
    return this.value;
  }
  subscribe(listener: (value: WorkspaceState) => void) {
    this.listeners.add(listener);
    listener(this.value);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private set(patch: Partial<WorkspaceState>) {
    if (this.disposed) return;
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener(this.value);
  }
  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private begin(busy: WorkspaceState["busy"]) {
    this.clearTimer();
    this.aborter?.abort();
    this.aborter = new AbortController();
    const epoch = ++this.epoch;
    this.set({ busy, error: null, pollingStopped: false });
    return { epoch, signal: this.aborter.signal };
  }
  private current(epoch: number) {
    return !this.disposed && epoch === this.epoch;
  }
  private async request(
    path: string,
    method: "GET" | "POST",
    signal: AbortSignal,
    input?: unknown,
  ): Promise<UiJob> {
    const response = await this.fetcher(path, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { Accept: "application/json", ...(input ? { "Content-Type": "application/json" } : {}) },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const text = await response.text();
    if (text.length > 32_768) throw new UiRequestError("RESPONSE_INVALID");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new UiRequestError("RESPONSE_INVALID");
    }
    if (!response.ok) {
      const error = z.object({ code: z.string().regex(/^[A-Z0-9_]{1,128}$/) }).safeParse(body);
      throw new UiRequestError(error.success ? error.data.code : "REQUEST_FAILED");
    }
    const envelope = z
      .object({ status: z.enum(["OK", "QUEUED", "REUSED", "CANCELLED"]), reused: z.boolean().optional() })
      .passthrough()
      .safeParse(body);
    if (!envelope.success) throw new UiRequestError("RESPONSE_INVALID");
    const { status: _status, reused: _reused, ...metadata } = envelope.data;
    const parsed = UiJobSchema.safeParse(metadata);
    if (!parsed.success) throw new UiRequestError("RESPONSE_INVALID");
    return parsed.data;
  }
  async launch(month: string) {
    if (this.disposed) return;
    if (!this.access.canLaunch) {
      this.set({ error: "LAUNCH_BLOCKED" });
      return;
    }
    if (this.value.busy || (this.value.job && !terminal(this.value.job))) return;
    const date = closingDate(month);
    if (!date) {
      this.set({ error: "INVALID_MONTH" });
      return;
    }
    const { epoch, signal } = this.begin("launch");
    try {
      const job = await this.request("/api/prediction/runs", "POST", signal, { closingDate: date });
      if (job.closingDate !== date) throw new UiRequestError("RESPONSE_INVALID");
      if (this.current(epoch)) {
        this.failures = 0;
        this.set({ job, busy: null, stale: false });
        this.schedule();
      }
    } catch (error) {
      if (this.current(epoch)) this.set({ busy: null, error: this.code(error) });
    }
  }
  async upload(file: File, month: string) {
    if (this.disposed || !this.access.canLaunch) {
      this.set({ error: "LAUNCH_BLOCKED" });
      return;
    }
    if (this.value.busy || (this.value.job && !terminal(this.value.job))) return;
    const date = closingDate(month);
    if (!date) {
      this.set({ error: "INVALID_MONTH" });
      return;
    }
    const { epoch, signal } = this.begin("upload");
    try {
      const call = async (url: string, init: RequestInit) => {
        const response = await this.fetcher(url, {
          ...init,
          cache: "no-store",
          credentials: "same-origin",
          signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
          headers: { Accept: "application/json", ...(init.headers ?? {}) },
        });
        const body = await response.json();
        if (!response.ok)
          throw new UiRequestError(typeof body?.code === "string" ? body.code : "REQUEST_FAILED");
        return body as Record<string, unknown>;
      };
      const started = await call("/api/prediction/uploads/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, size: file.size, closingDate: date }),
      });
      const uploadId = String(started.uploadId),
        chunkBytes = Number(started.chunkBytes),
        count = Number(started.chunkCount);
      for (let seq = 0; seq < count; seq++) {
        const bytes = new Uint8Array(
          await file.slice(seq * chunkBytes, Math.min(file.size, (seq + 1) * chunkBytes)).arrayBuffer(),
        );
        let binary = "";
        for (let offset = 0; offset < bytes.length; offset += 0x8000)
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
        await call(`/api/prediction/uploads/${uploadId}/chunk`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ seq, base64: btoa(binary) }),
        });
      }
      const body = await call(`/api/prediction/uploads/${uploadId}/complete`, { method: "POST" });
      const {
        status: _status,
        source: _source,
        historyRows: _history,
        forecastRows: _forecast,
        ...metadata
      } = body;
      const parsed = UiJobSchema.parse(metadata);
      if (this.current(epoch)) {
        this.set({ job: parsed, busy: null, stale: false });
        this.schedule();
      }
    } catch (error) {
      if (this.current(epoch)) this.set({ busy: null, error: this.code(error) });
    }
  }
  async load(id: string) {
    if (!this.access.canRead || this.disposed) {
      this.set({ error: "PREDICTION_ACCESS_DENIED" });
      return;
    }
    if (!z.uuid().safeParse(id).success) {
      this.set({ error: "INVALID_RUN_ID" });
      return;
    }
    if (this.value.busy === "launch" || this.value.busy === "cancel") return;
    this.failures = 0;
    await this.read(id, false);
  }
  private async read(id: string, automatic: boolean) {
    const { epoch, signal } = this.begin(automatic ? null : "read");
    try {
      const job = await this.request(`/api/prediction/runs/${id}`, "GET", signal);
      if (job.runId !== id) throw new UiRequestError("RESPONSE_INVALID");
      if (this.current(epoch)) {
        this.failures = 0;
        this.set({ job, busy: null, stale: false });
        this.schedule();
      }
    } catch (error) {
      if (!this.current(epoch)) return;
      const code = this.code(error);
      // Authorization/shape failures are never retried; retain last confirmed state.
      const retry =
        ![
          "PREDICTION_UNAUTHENTICATED",
          "PREDICTION_ACCESS_DENIED",
          "PREDICTION_JOB_NOT_FOUND",
          "RESPONSE_INVALID",
        ].includes(code) && ++this.failures < 3;
      this.set({ busy: null, error: code, stale: true, pollingStopped: !retry });
      if (retry)
        this.timer = setTimeout(
          () => {
            void this.read(id, true);
          },
          Math.min(8000, 2000 * 2 ** (this.failures - 1)),
        );
    }
  }
  private schedule() {
    if (this.value.job && !terminal(this.value.job))
      this.timer = setTimeout(() => {
        if (this.value.job) void this.read(this.value.job.runId, true);
      }, 2000);
  }
  async cancel() {
    const job = this.value.job;
    if (
      this.disposed ||
      !job ||
      terminal(job) ||
      this.value.busy === "launch" ||
      this.value.busy === "cancel"
    )
      return;
    if (!this.access.canCancel) {
      this.set({ error: "PREDICTION_ACCESS_DENIED" });
      return;
    }
    const { epoch, signal } = this.begin("cancel");
    try {
      const cancelled = await this.request(`/api/prediction/runs/${job.runId}/cancel`, "POST", signal);
      if (cancelled.runId !== job.runId || cancelled.state !== "CANCELLED")
        throw new UiRequestError("RESPONSE_INVALID");
      if (this.current(epoch)) this.set({ job: cancelled, busy: null, stale: false });
    } catch (error) {
      if (this.current(epoch))
        this.set({ busy: null, error: this.code(error), stale: true, pollingStopped: true });
    }
  }
  private code(error: unknown) {
    return error instanceof UiRequestError ? error.code : "NETWORK_UNAVAILABLE";
  }
  dispose() {
    this.disposed = true;
    this.epoch++;
    this.clearTimer();
    this.aborter?.abort();
    this.listeners.clear();
  }
}
