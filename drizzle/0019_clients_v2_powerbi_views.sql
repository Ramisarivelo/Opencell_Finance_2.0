-- Vues de la base clients lues par Power BI (même principe que 0008 : le rôle `powerbi_reader` n'a de droits
-- que sur des vues ; les colonnes d'audit, auteurs et notes n'y figurent pas). Remplacent celles de la première
-- version (une seule table « customer »), jamais branchées dans un rapport.
DROP VIEW IF EXISTS "public"."customer_billing_line_powerbi";--> statement-breakpoint
DROP VIEW IF EXISTS "public"."customer_powerbi";--> statement-breakpoint
CREATE VIEW "public"."end_customer_powerbi" AS (
  select e.id, e.name, e.status, e.short_code, e.group_name, e.country,
    b.name as billable_customer, e.updated_at
  from end_customer e
  left join billable_customer b on b.id = e.billable_customer_id
);--> statement-breakpoint
CREATE VIEW "public"."billable_customer_powerbi" AS (
  select b.id, b.name, b.legal_name, b.status, b.pennylane_customer_id, b.country, b.city, b.currency,
    b.vat_rate, b.vat_regime, b.payment_delay_days, b.updated_at
  from billable_customer b
);--> statement-breakpoint
CREATE VIEW "public"."billing_line_powerbi" AS (
  select l.id, e.name as end_customer, e.short_code as customer_short_code,
    coalesce(lb.name, eb.name) as billable_customer, l.kind, l.long_code,
    split_part(l.long_code, '-', 1) as short_code, l.project_code, l.project_name, l.product,
    l.frequency, l.first_billing_date, l.first_billing_source,
    coalesce(l.vat_rate, lb.vat_rate, eb.vat_rate) as vat_rate,
    coalesce(l.payment_delay_days, lb.payment_delay_days, eb.payment_delay_days) as payment_delay_days,
    l.revenue_category, l.deal_status, l.status, l.updated_at
  from billing_line l
  join end_customer e on e.id = l.end_customer_id
  left join billable_customer lb on lb.id = l.billable_customer_id
  left join billable_customer eb on eb.id = e.billable_customer_id
);
