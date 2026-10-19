import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, it } from "vitest";

it("applique les migrations versionnées sur une base vide et peut les rejouer", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: "drizzle" });
    await migrate(db, { migrationsFolder: "drizzle" });
    const tables = await client.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
    );
    expect(tables.rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining([
        "mrr",
        "mrr_version",
        "billing_completion",
        "cutoff_draft",
        "billing_revenue_run",
        "billing_revenue_line",
      ]),
    );
    // La vue de lecture Power BI existe après les migrations et se lit sans erreur.
    const view = await client.query("SELECT count(*)::int AS n FROM billing_revenue_active");
    expect((view.rows[0] as { n: number }).n).toBe(0);
  } finally {
    await client.close();
  }
});
