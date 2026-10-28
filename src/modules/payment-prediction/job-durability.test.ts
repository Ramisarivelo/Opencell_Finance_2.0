import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { PREDICTION_JOB_GUARDS_SQL } from "@/lib/db/prediction-guards";

it("INT05 SQL migration keeps the job/result guards in sync", async () => {
  const migration = await readFile("drizzle/0011_prediction_jobs.sql", "utf8");
  expect(migration.replaceAll("\r\n", "\n")).toContain(
    PREDICTION_JOB_GUARDS_SQL.trim().replaceAll("\r\n", "\n"),
  );
  expect(migration).not.toMatch(/date_paid/i);
});
