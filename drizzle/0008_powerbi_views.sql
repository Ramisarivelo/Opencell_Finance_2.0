-- Vues lues par Power BI. Le rôle `powerbi_reader` n'a de droits que sur des vues (exécutées avec les droits
-- du propriétaire) : une table brute lui est refusée.
CREATE VIEW "public"."overdue_correction_powerbi" AS (
  select company_id, invoice_id, expected_date, revision, updated_at
  from overdue_correction
);--> statement-breakpoint
CREATE VIEW "public"."overdue_payment_date_powerbi" AS (
  select company_id, pennylane_invoice_id, invoice_line_id, invoice_id, customer, due_date, currency,
    amount_incl_vat, base_amount_ex_vat, invoice_remaining, expected_payment_date, revision,
    validated_by, validated_at, status, closed_at
  from overdue_payment_date
);--> statement-breakpoint
CREATE VIEW "public"."fae_accrual_active" AS (
  select id, validation_id, closing_month, accrual_date, end_customer, billable_customer, invoice_label,
    long_code, short_code, project, revenue_category, revenue_sub_category, base_amount_ex_vat, vat_rate,
    amount_vat, amount_inc_vat, currency, period_start_date, period_end_date, invoice_date,
    payment_delay_days, date_payment_expected, account, source, line_no, validated_by, validated_at,
    source_draft_revision
  from fae_accrual
  where status = 'active'
);
