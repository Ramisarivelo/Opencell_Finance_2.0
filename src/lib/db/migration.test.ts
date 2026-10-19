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
    // Vues des retards et de la FAE : lisibles par Power BI (rôle sans droit sur les tables).
    for (const name of ["overdue_correction_powerbi", "overdue_payment_date_powerbi", "fae_accrual_active"]) {
      const result = await client.query(`SELECT count(*)::int AS n FROM ${name}`);
      expect((result.rows[0] as { n: number }).n).toBe(0);
    }
    await client.query(
      `INSERT INTO fae_accrual (validation_id, closing_month, accrual_date, base_amount_ex_vat, amount_vat,
         amount_inc_vat, line_no, status, validated_by, source_draft_revision)
       VALUES (gen_random_uuid(), '2026-09', '2026-09-30', 1, 0, 1, 1, 'active', 'a@b.c', 0),
              (gen_random_uuid(), '2026-09', '2026-09-30', 2, 0, 2, 2, 'superseded', 'a@b.c', 0)`,
    );
    const active = await client.query("SELECT line_no FROM fae_accrual_active");
    expect(active.rows).toEqual([{ line_no: 1 }]);
  } finally {
    await client.close();
  }
});
