/** Independent read controller: filters never reach POST /runs or the model. */
import {
  type ResultFilters,
  ResultFiltersSchema,
  type ResultsPage,
  ResultsPageSchema,
  resultFilterParams,
} from "../results-contracts";
export type ResultsState = { data: ResultsPage | null; loading: boolean; error: string | null };
export const EMPTY_RESULTS: ResultsState = { data: null, loading: false, error: null };
export class ResultsReader {
  private value: ResultsState = { ...EMPTY_RESULTS };
  private listeners = new Set<(value: ResultsState) => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private aborter: AbortController | null = null;
  private epoch = 0;
  private disposed = false;
  constructor(private fetcher: typeof fetch = fetch) {}
  snapshot() {
    return this.value;
  }
  subscribe(listener: (value: ResultsState) => void) {
    this.listeners.add(listener);
    listener(this.value);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private set(value: ResultsState) {
    if (this.disposed) return;
    this.value = value;
    for (const fn of this.listeners) fn(value);
  }
  clear() {
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.aborter?.abort();
    this.set({ ...EMPTY_RESULTS });
  }
  load(jobId: string, expectedRunId: string, filters: ResultFilters, immediate = false) {
    if (this.disposed) return;
    filters = ResultFiltersSchema.parse(filters);
    this.clear();
    const epoch = this.epoch;
    this.aborter = new AbortController();
    const signal = this.aborter.signal;
    this.set({ data: null, loading: true, error: null });
    this.timer = setTimeout(
      () => {
        void this.read(jobId, expectedRunId, filters, epoch, signal);
      },
      immediate ? 0 : 300,
    );
  }
  private async read(
    jobId: string,
    runId: string,
    filters: ResultFilters,
    epoch: number,
    signal: AbortSignal,
  ) {
    try {
      const response = await this.fetcher(
        `/api/prediction/runs/${jobId}/results?${resultFilterParams(filters)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          headers: { Accept: "application/json" },
        },
      );
      const text = await response.text();
      if (text.length > 2_000_000) throw Error("RESPONSE_INVALID");
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw Error("RESPONSE_INVALID");
      }
      if (!response.ok) {
        const code =
          raw &&
          typeof raw === "object" &&
          "code" in raw &&
          typeof raw.code === "string" &&
          /^[A-Z0-9_]{1,128}$/.test(raw.code)
            ? raw.code
            : "REQUEST_FAILED";
        throw Error(code);
      }
      const parsed = ResultsPageSchema.safeParse(raw);
      if (!parsed.success) throw Error("RESPONSE_INVALID");
      const data = parsed.data;
      if (
        data.jobId !== jobId ||
        data.runId !== runId ||
        JSON.stringify(data.filters) !== JSON.stringify(filters)
      )
        throw Error("RESPONSE_INVALID");
      if (!this.disposed && this.epoch === epoch) this.set({ data, loading: false, error: null });
    } catch (error) {
      if (!this.disposed && this.epoch === epoch) {
        const code =
          error instanceof Error && /^[A-Z0-9_]{1,128}$/.test(error.message)
            ? error.message
            : "NETWORK_UNAVAILABLE";
        this.set({ data: null, loading: false, error: code });
      }
    }
  }
  dispose() {
    this.clear();
    this.disposed = true;
    this.listeners.clear();
  }
}
