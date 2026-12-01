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
    for (const name of [
      "overdue_correction_powerbi",
      "overdue_payment_date_powerbi",
      "fae_accrual_active",
      "pennylane_invoice_powerbi",
      "pennylane_customer_powerbi",
      "pennylane_customer_invoice_powerbi",
    ]) {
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
    // Base clients : clients finaux et facturés distincts ; vues Power BI (TVA, délai et client facturé hérités).
    await client.query(
      `INSERT INTO billable_customer (id, name, name_key, legal_name, pennylane_customer_id, vat_rate, payment_delay_days, created_by, updated_by)
       VALUES ('00000000-0000-0000-0000-000000000001', 'Worldline', 'worldline', 'WORLDLINE FRANCE SAS', '111936319', 0.2, 60, 'a@b.c', 'a@b.c')`,
    );
    await client.query(
      `INSERT INTO end_customer (id, name, name_key, short_code, billable_customer_id, created_by, updated_by)
       VALUES ('00000000-0000-0000-0000-000000000002', 'IDFm', 'idfm', 'IDF', '00000000-0000-0000-0000-000000000001', 'a@b.c', 'a@b.c'),
              ('00000000-0000-0000-0000-000000000003', 'Worldline', 'worldline', 'WOR', '00000000-0000-0000-0000-000000000001', 'a@b.c', 'a@b.c')`,
    );
    await client.query(
      `INSERT INTO billing_line (end_customer_id, kind, long_code, project_code, product, line_key, frequency, first_billing_date, created_by, updated_by)
       VALUES ('00000000-0000-0000-0000-000000000002', 'mrr', 'SUIDF-FR-XXX', 'IDF-FR-XXX', 'Licence', 'suidf fr xxx|licence', 'Quarterly', '2026-01-15', 'a@b.c', 'a@b.c')`,
    );
    const ends = await client.query(
      "SELECT name, short_code, billable_customer FROM end_customer_powerbi ORDER BY name",
    );
    expect(ends.rows).toEqual([
      { name: "IDFm", short_code: "IDF", billable_customer: "Worldline" },
      { name: "Worldline", short_code: "WOR", billable_customer: "Worldline" },
    ]);
    const bills = await client.query(
      "SELECT name, pennylane_customer_id, payment_delay_days FROM billable_customer_powerbi",
    );
    expect(bills.rows).toEqual([
      { name: "Worldline", pennylane_customer_id: "111936319", payment_delay_days: 60 },
    ]);
    const lines = await client.query(
      "SELECT end_customer, billable_customer, short_code, long_code, first_billing_date::text, vat_rate::float, payment_delay_days FROM billing_line_powerbi",
    );
    expect(lines.rows).toEqual([
      {
        end_customer: "IDFm",
        billable_customer: "Worldline",
        short_code: "SUIDF",
        long_code: "SUIDF-FR-XXX",
        first_billing_date: "2026-01-15",
        vat_rate: 0.2,
        payment_delay_days: 60,
      },
    ]);
    // Les vues de la première version ont été remplacées.
    await expect(client.query("SELECT 1 FROM customer_powerbi")).rejects.toThrow();
    // Vues remplacées par la table finale.
    await expect(client.query("SELECT 1 FROM pennylane_invoice_line_category_powerbi")).rejects.toThrow();
    // Factures Pennylane : une ligne par facture × ligne × catégorie, au moins une par facture.
    await client.query(
      `INSERT INTO pennylane_invoice (company_id, invoice_id, invoice_number, raw, paid, paid_date)
       VALUES ('c', '1', 'F-1', '{}', true, '2026-11-15'), ('c', '2', 'F-2', '{}', false, null)`,
    );
    await client.query(
      `INSERT INTO pennylane_invoice_line (company_id, invoice_id, line_id, position, amount_ex_vat, raw)
       VALUES ('c', '1', '11', 0, 100, '{}'), ('c', '1', '12', 1, 10.01, '{}')`,
    );
    await client.query(
      `INSERT INTO pennylane_invoice_category (company_id, invoice_id, category_id, label, weight, category_group_id, raw)
       VALUES ('c', '1', 'a', 'SU-ACM-FR-001', 0.75, '809382', '{}'), ('c', '1', 'b', 'New', 1, '1891778', '{}')`,
    );
    const invoices = await client.query(
      `SELECT invoice_number, line_id, category_label, weighted_amount_ex_vat::text AS w, paid_date::text AS paid
       FROM pennylane_customer_invoice_powerbi WHERE category_group_id = '809382' OR invoice_id = '2'
       ORDER BY invoice_id, line_id`,
    );
    expect(invoices.rows).toEqual([
      {
        invoice_number: "F-1",
        line_id: "11",
        category_label: "SU-ACM-FR-001",
        w: "75.00",
        paid: "2026-11-15",
      },
      {
        invoice_number: "F-1",
        line_id: "12",
        category_label: "SU-ACM-FR-001",
        w: "7.51",
        paid: "2026-11-15",
      },
      { invoice_number: "F-2", line_id: null, category_label: null, w: null, paid: null },
    ]);
  } finally {
    await client.close();
  }
});
