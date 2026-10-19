import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestDb } from "@/lib/db/testing";
import { REVENUE_COLUMNS } from "../engine/forecast/types";
import { appendLines, beginRun, commitRun, PublishError, type RevenueLineInput } from "./repository";

const SHA = "a".repeat(64);

function line(n: number, scenario = "BC", edited = false): RevenueLineInput {
  const out: Record<string, unknown> = { lineNo: n, scenario, edited };
  for (const c of REVENUE_COLUMNS) {
    out[c.key] =
      c.type === "date"
        ? "2026-11-01"
        : c.type === "money"
          ? "100.00"
          : c.type === "rate"
            ? "0.200000"
            : `${c.key}-${n}`;
  }
  return out as RevenueLineInput;
}
function begin(runId: string, month = "2026-10") {
  return {
    runId,
    closingMonth: month,
    sourceKind: "import" as const,
    sourceRef: "MRR.xlsx",
    sourceSha256: SHA,
    options: { scenarios: ["BC"], paymentDelayMode: "customer" as const, strict: true },
  };
}
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
async function query<T>(db: TestDb, statement: ReturnType<typeof sql>): Promise<T[]> {
  const r = (await db.execute(statement)) as unknown as { rows: T[] };
  return r.rows;
}
async function active(db: TestDb) {
  return query<{ run_id: string; scenario: string; line_no: number }>(
    db,
    sql`select run_id, scenario, line_no from billing_revenue_active order by 1,3`,
  );
}

describe("publication Neon", () => {
  it("n'expose rien avant le commit, puis la publication active", async () => {
    const db = await createTestDb();
    await beginRun(db, "a@x.fr", begin(A));
    await appendLines(db, "a@x.fr", A, [line(1), line(2, "MC")]);
    expect(await active(db)).toHaveLength(0);
    const done = await commitRun(db, "a@x.fr", A, 2);
    expect(done).toMatchObject({ rowCount: 2, superseded: 0 });
    expect((await active(db)).map((r) => r.scenario)).toEqual(["BC", "MC"]);
  });

  it("une nouvelle publication du même mois remplace l'ancienne sans la supprimer", async () => {
    const db = await createTestDb();
    await beginRun(db, "a@x.fr", begin(A));
    await appendLines(db, "a@x.fr", A, [line(1), line(2)]);
    await commitRun(db, "a@x.fr", A, 2);
    await beginRun(db, "b@x.fr", begin(B));
    await appendLines(db, "b@x.fr", B, [line(1, "BC", true)]);
    const done = await commitRun(db, "b@x.fr", B, 1);
    expect(done.superseded).toBe(1);
    const rows = await active(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].run_id).toBe(B);
    const runs = await query<{ id: string; status: string; edited_row_count: number }>(
      db,
      sql`select id, status, edited_row_count from billing_revenue_run order by status`,
    );
    expect(runs.map((r) => r.status)).toEqual(["active", "superseded"]);
    expect(runs.find((r) => r.id === B)?.edited_row_count).toBe(1);
    const [total] = await query<{ n: number }>(db, sql`select count(*)::int as n from billing_revenue_line`);
    expect(total.n).toBe(3);
  });

  it("un autre mois n'est pas remplacé", async () => {
    const db = await createTestDb();
    await beginRun(db, "a@x.fr", begin(A, "2026-09"));
    await appendLines(db, "a@x.fr", A, [line(1)]);
    await commitRun(db, "a@x.fr", A, 1);
    await beginRun(db, "a@x.fr", begin(B, "2026-10"));
    await appendLines(db, "a@x.fr", B, [line(1)]);
    await commitRun(db, "a@x.fr", B, 1);
    expect(await active(db)).toHaveLength(2);
  });

  it("commit idempotent, blocs rejouables, compte contrôlé", async () => {
    const db = await createTestDb();
    await beginRun(db, "a@x.fr", begin(A));
    await beginRun(db, "a@x.fr", begin(A));
    await appendLines(db, "a@x.fr", A, [line(1), line(2)]);
    const replay = await appendLines(db, "a@x.fr", A, [line(2), line(3)]);
    expect(replay.received).toBe(3);
    await expect(commitRun(db, "a@x.fr", A, 5)).rejects.toMatchObject({ code: "COUNT_MISMATCH" });
    expect(await active(db)).toHaveLength(0);
    await commitRun(db, "a@x.fr", A, 3);
    const again = await commitRun(db, "a@x.fr", A, 3);
    expect(again.already).toBe(true);
    await expect(appendLines(db, "a@x.fr", A, [line(9)])).rejects.toBeInstanceOf(PublishError);
  });

  it("refuse un autre auteur et une ligne mal formée", async () => {
    const db = await createTestDb();
    await beginRun(db, "a@x.fr", begin(A));
    await expect(appendLines(db, "z@x.fr", A, [line(1)])).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(appendLines(db, "a@x.fr", A, [{ ...line(1), baseAmountExVat: "abc" }])).rejects.toThrow();
  });

  it("insère plus de 500 lignes par lots", async () => {
    const db = await createTestDb();
    await beginRun(db, "a@x.fr", begin(A));
    await appendLines(
      db,
      "a@x.fr",
      A,
      Array.from({ length: 1000 }, (_, i) => line(i + 1)),
    );
    expect((await commitRun(db, "a@x.fr", A, 1000)).rowCount).toBe(1000);
  });
});
