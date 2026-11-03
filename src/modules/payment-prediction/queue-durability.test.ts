import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, it } from "vitest";
import type { Db } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { PredictionJobRepository } from "./job-repository";

it("INT05 restores queued work from disk and fences an expired owner", async () => {
  const parent = resolve(process.env.PREDICTION_TEST_TEMP_ROOT ?? tmpdir());
  const folder = await mkdtemp(join(parent, "opencell-int05-synthetic-"));

  const target = resolve(folder);
  if (
    !target.startsWith(parent + sep) ||
    !target.slice(parent.length + 1).startsWith("opencell-int05-synthetic-")
  )
    throw new Error("UNSAFE_TEST_PATH");
  let client: PGlite | null = new PGlite(folder);
  try {
    const typed = drizzle({ client, schema, casing: "snake_case" });
    await migrate(typed, { migrationsFolder: "drizzle" });
    const scope = "SYNTHETIC-DISK-JOB";
    const repo = new PredictionJobRepository(typed as unknown as Db, scope);
    const created = await repo.create({
      id: randomUUID(),
      actor: "test@synthetic.example",
      closingDate: "2026-09-30",
      contractVersion: "payment-prediction/1.0.0",
      modelVersion: "SYNTHETIC",
      rulesVersion: "SYNTHETIC",
      featureVersion: "SYNTHETIC",
      identityVersion: "evt-v1",
      idempotencyKey: randomUUID(),
      maxAttempts: 2,
    });
    expect((await repo.claimNext("OLD-ATTEMPT", 30))?.attempts).toBe(1);
    const snapshot = await client.dumpDataDir();
    await client.close();
    client = new PGlite(`memory://opencell-int05-${randomUUID()}`, { loadDataDir: snapshot });
    const second = drizzle({ client, schema, casing: "snake_case" });
    const resumed = new PredictionJobRepository(second as unknown as Db, scope);
    expect((await resumed.get(created.job.id)).leaseOwner).toBe("OLD-ATTEMPT");
    await second
      .update(schema.predictionJob)
      .set({ leaseExpiresAt: new Date(0) })
      .where(eq(schema.predictionJob.id, created.job.id));
    await expect(resumed.heartbeat(created.job.id, "OLD-ATTEMPT", 30)).rejects.toMatchObject({
      code: "PREDICTION_JOB_LEASE_LOST",
    });
    expect((await resumed.claimNext("NEW-ATTEMPT", 30))?.attempts).toBe(2);
    await expect(resumed.fail(created.job.id, "OLD-ATTEMPT", "NETWORK_ERROR")).rejects.toMatchObject({
      code: "PREDICTION_JOB_LEASE_LOST",
    });
    await expect(
      new PredictionJobRepository(second as unknown as Db, "WRONG-SCOPE").get(created.job.id),
    ).rejects.toMatchObject({ status: 404 });
    await resumed.cancel(created.job.id, "test@synthetic.example");
    expect((await resumed.get(created.job.id)).state).toBe("CANCELLED");
    expect(await second.select().from(schema.predictionResult)).toHaveLength(0);
  } finally {
    await client?.close();
    await rm(target, { recursive: true, force: true });
  }
}, 60_000);
