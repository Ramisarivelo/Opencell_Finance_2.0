import "server-only";
import { execFile } from "node:child_process";
import { delimiter, resolve } from "node:path";
import { z } from "zod";
import { PredictionEngineError } from "./errors";

const MAX_EXCHANGE_BYTES = 32 * 1024 * 1024;
export type EngineConfig = {
  python: string;
  cwd: string;
  directory: string;
  manifestSha256: string;
  timeoutMs: number;
};
export type EngineRunner = (request: unknown, signal?: AbortSignal) => Promise<unknown>;
const text = z.string().trim().min(1);

/** Only the separate worker may run Python; never a Vercel/edge function. */
export function assertEngineExecutionAllowed() {
  if (process.env.VERCEL || process.env.NEXT_RUNTIME === "edge")
    throw new PredictionEngineError("ENGINE_SERVERLESS_UNSUPPORTED");
}
export function engineConfigFromEnvironment(): EngineConfig {
  assertEngineExecutionAllowed();
  const value = z
    .object({
      python: text,
      cwd: text,
      directory: text,
      manifestSha256: z.string().regex(/^[0-9a-f]{64}$/),
      timeoutMs: z.coerce.number().int().min(1000).max(600_000),
    })
    .safeParse({
      python: process.env.PAYMENT_PREDICTION_PYTHON ?? "python",
      cwd: process.env.PAYMENT_PREDICTION_ENGINE_CWD,
      directory: process.env.PAYMENT_PREDICTION_ENGINE_DIRECTORY,
      manifestSha256: process.env.PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256,
      timeoutMs: process.env.PAYMENT_PREDICTION_ENGINE_TIMEOUT_MS ?? 120_000,
    });
  if (!value.success) throw new PredictionEngineError("APPROVED_ENGINE_NOT_CONFIGURED");
  return value.data;
}

/** No token, DB credential, archive key or app secret is passed to the model process. */
function pythonEnvironment(config: EngineConfig): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  for (const name of [
    "PATH",
    "Path",
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "VIRTUAL_ENV",
  ])
    if (process.env[name]) env[name] = process.env[name];
  return {
    ...env,
    PAYMENT_PREDICTION_ENGINE_DIRECTORY: config.directory,
    PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256: config.manifestSha256,
    PYTHONPATH: [resolve(config.cwd, "src"), resolve(config.cwd)].join(delimiter),
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONUNBUFFERED: "1",
    PYTHONUTF8: "1",
  };
}

function execute(
  config: EngineConfig,
  input: string,
  check: boolean,
  signal?: AbortSignal,
): Promise<unknown> {
  assertEngineExecutionAllowed();
  if (Buffer.byteLength(input, "utf8") > MAX_EXCHANGE_BYTES)
    throw new PredictionEngineError("REQUEST_SIZE_LIMIT");
  return new Promise((resolveResult, reject) => {
    const child = execFile(
      config.python,
      ["-m", "serving.cli", ...(check ? ["--check"] : [])],
      {
        cwd: config.cwd,
        env: pythonEnvironment(config),
        timeout: config.timeoutMs,
        maxBuffer: MAX_EXCHANGE_BYTES,
        windowsHide: true,
        encoding: "utf8",
        signal,
        killSignal: "SIGKILL",
      },
      (error, stdout, stderr) => {
        if (error) {
          const failure = error as NodeJS.ErrnoException & { killed?: boolean };
          const code = signal?.aborted
            ? "ENGINE_CANCELLED"
            : failure.code === "ENOENT"
              ? "ENGINE_NOT_INSTALLED"
              : failure.killed
                ? "ENGINE_TIMEOUT"
                : codeFromStderr(stderr);
          reject(new PredictionEngineError(code));
          return;
        }
        try {
          resolveResult(JSON.parse(stdout) as unknown);
        } catch {
          reject(new PredictionEngineError("ENGINE_RESPONSE_INVALID"));
        }
      },
    );
    // execFile does not feed stdin itself. Close it even for the preflight call.
    child.stdin?.on("error", () => {
      /* the process callback reports early exit/EPIPE */
    });
    child.stdin?.end(input, "utf8");
  });
}
export async function runApprovedEngine(config: EngineConfig, request: unknown, signal?: AbortSignal) {
  return execute(config, JSON.stringify(request), false, signal);
}
export async function verifyApprovedEngine(config: EngineConfig, signal?: AbortSignal): Promise<void> {
  const result = await execute(config, "", true, signal);
  if (
    !z.strictObject({ status: z.literal("READY"), publicationAuthorized: z.literal(false) }).safeParse(result)
      .success
  )
    throw new PredictionEngineError("ENGINE_PREFLIGHT_INVALID");
}
function codeFromStderr(stderr: unknown): string {
  if (typeof stderr !== "string") return "ENGINE_REQUEST_REJECTED";
  try {
    const parsed = z
      .object({ status: z.literal("BLOCKED"), code: z.string().regex(/^[A-Z0-9_]{1,128}$/) })
      .safeParse(JSON.parse(stderr));
    return parsed.success ? parsed.data.code : "ENGINE_REQUEST_REJECTED";
  } catch {
    return "ENGINE_REQUEST_REJECTED";
  }
}
