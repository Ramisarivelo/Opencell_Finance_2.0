/** INT02: explicit extraction failures; never return a partial success. */
export class PredictionSourceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly solution: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(`${code}: ${message} Solution : ${solution}`);
    this.name = "PredictionSourceError";
  }
}

/** INT05: stable job/API diagnostic. The HTTP status is never derived from a message. */
export class PredictionJobError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
  ) {
    super(`${code}: ${message}`);
    this.name = "PredictionJobError";
  }
}

/** INT05: approved-engine boundary failure, safe to persist without paths or inputs. */
export class PredictionEngineError extends Error {
  constructor(public readonly code: string) {
    super(code);
    this.name = "PredictionEngineError";
  }
}
