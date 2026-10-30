import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  assertEngineExecutionAllowed,
  type EngineConfig,
  runApprovedEngine,
  verifyApprovedEngine,
} from "./engine";

const candidates = [
  process.env.TEST_PREDICTION_PYTHON,
  resolve(process.cwd(), "../.venv/Scripts/python.exe"),
  resolve(process.cwd(), "../.venv/bin/python"),
];
const python = candidates.find((p) => p && existsSync(p));
const suite = it.skipIf(!python);
let folder = "";
let config: EngineConfig;
beforeAll(async () => {
  if (!python) return;
  const parent = resolve(process.env.PREDICTION_TEST_TEMP_ROOT ?? tmpdir());
  folder = await mkdtemp(join(parent, "opencell-int05-transport-synthetic-"));
  await mkdir(join(folder, "serving"));
  await writeFile(join(folder, "serving/__init__.py"), "");
  await writeFile(
    join(folder, "serving/cli.py"),
    [
      "# SYNTHETIC TRANSPORT FIXTURE, not a model or business approval.",
      "import sys, json, time, os",
      'if sys.argv[1:] == ["--check"]:',
      '    print(json.dumps({"status":"READY", "publicationAuthorized":False})); sys.exit(0)',
      "request = json.load(sys.stdin)",
      'if request.get("op") == "wait": time.sleep(20)',
      'if request.get("op") == "blocked":',
      '    print(json.dumps({"status":"BLOCKED","code":"MODEL_APPROVAL_PENDING"}), file=sys.stderr); sys.exit(2)',
      'if request.get("op") == "invalid": print("NOT_JSON"); sys.exit(0)',
      'print(json.dumps({"echo":request,"secretPresent":bool(os.getenv("PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON"))}))',
    ].join("\n"),
  );
  config = { python, cwd: folder, directory: folder, manifestSha256: "0".repeat(64), timeoutMs: 3000 };
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (folder) {
    const parent = resolve(process.env.PREDICTION_TEST_TEMP_ROOT ?? tmpdir());
    const target = resolve(folder);
    if (
      !target.startsWith(parent + sep) ||
      !target.slice(parent.length + 1).startsWith("opencell-int05-transport-synthetic-")
    )
      throw new Error("UNSAFE_TEST_PATH");
    await rm(target, { recursive: true, force: true });
  }
});
suite("feeds JSON to stdin, closes it, and does not inherit archive secrets", async () => {
  vi.stubEnv("PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON", "SYNTHETIC_NOT_A_REAL_KEY");
  expect(await runApprovedEngine(config, { syntheticTestData: true, label: "échéance" })).toEqual({
    echo: { syntheticTestData: true, label: "échéance" },
    secretPresent: false,
  });
  await expect(verifyApprovedEngine(config)).resolves.toBeUndefined();
});
suite("returns stable approval errors and rejects invalid replies", async () => {
  await expect(runApprovedEngine(config, { op: "blocked" })).rejects.toMatchObject({
    code: "MODEL_APPROVAL_PENDING",
  });
  await expect(runApprovedEngine(config, { op: "invalid" })).rejects.toMatchObject({
    code: "ENGINE_RESPONSE_INVALID",
  });
});
suite("kills a process exceeding the engine timeout", async () => {
  await expect(runApprovedEngine({ ...config, timeoutMs: 150 }, { op: "wait" })).rejects.toMatchObject({
    code: "ENGINE_TIMEOUT",
  });
});
suite("aborts a running process cooperatively", async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150);
  try {
    await expect(runApprovedEngine(config, { op: "wait" }, controller.signal)).rejects.toMatchObject({
      code: "ENGINE_CANCELLED",
    });
  } finally {
    clearTimeout(timer);
  }
});
suite("the real INT04 CLI blocks before reading input without an approved manifest", async () => {
  const actual = {
    ...config,
    timeoutMs: 15_000,
    cwd: resolve(process.cwd(), "analyses", "Forecast_delai_reglement"),
  };
  await expect(verifyApprovedEngine(actual)).rejects.toMatchObject({ code: "APPROVAL_MANIFEST_MISSING" });
});
it("refuses engine execution inside Vercel", () => {
  vi.stubEnv("VERCEL", "1");
  try {
    expect(assertEngineExecutionAllowed).toThrow("ENGINE_SERVERLESS_UNSUPPORTED");
  } finally {
    vi.unstubAllEnvs();
  }
});
