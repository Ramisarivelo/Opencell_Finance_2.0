-- Vues de la base clients lues par Power BI (même principe que 0008 : le rôle `powerbi_reader` n'a de
-- droits que sur des vues). Les colonnes d'audit (auteurs) n'y figurent pas.
CREATE VIEW "public"."customer_powerbi" AS (
  select c.id, c.name, c.status, b.name as billable_customer, c.country, c.short_code, c.group_name,
    c.currency, c.vat_rate, c.vat_regime, c.payment_delay_days, c.pennylane_customer_id, c.updated_at
  from customer c
  left join customer b on b.id = c.billable_customer_id
);--> statement-breakpoint
CREATE VIEW "public"."customer_billing_line_powerbi" AS (
  select l.id, c.name as customer, l.kind, l.project_code, l.project_name, l.product, l.frequency,
    coalesce(l.vat_rate, c.vat_rate) as vat_rate, l.first_billing_date,
    coalesce(l.payment_delay_days, c.payment_delay_days) as payment_delay_days,
    l.revenue_category, l.deal_status, l.status, l.updated_at
  from customer_billing_line l
  join customer c on c.id = l.customer_id
);
