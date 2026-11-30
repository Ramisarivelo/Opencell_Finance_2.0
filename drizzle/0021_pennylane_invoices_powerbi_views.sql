-- Vues Power BI des factures Pennylane (même principe que 0008 : le rôle `powerbi_reader` n'a de droits que
-- sur des vues). Sans la réponse brute `raw` (trop lourde pour un rapport) ni les colonnes techniques de
-- synchronisation.
CREATE VIEW "public"."pennylane_invoice_powerbi" AS (
  select i.company_id, i.invoice_id, i.invoice_number, i.label, i.status, i.draft, i.credit_note, i.paid,
    i.customer_id, c.name as customer_name, i.currency, i.exchange_rate, i.invoice_date, i.due_date,
    i.amount_incl_vat, i.amount_ex_vat, i.amount_vat, i.remaining_incl_vat, i.amount_incl_vat_eur,
    i.amount_vat_eur, i.credited_invoice_id, i.external_reference, i.pennylane_created_at,
    i.pennylane_updated_at, i.archived_at, i.synced_at
  from pennylane_invoice i
  left join pennylane_customer c on c.company_id = i.company_id and c.customer_id = i.customer_id
);--> statement-breakpoint
CREATE VIEW "public"."pennylane_invoice_line_powerbi" AS (
  select l.company_id, l.invoice_id, i.invoice_number, l.line_id, l.position, l.label, l.description,
    l.product_id, l.quantity, l.unit, l.unit_price, l.vat_rate, l.currency, l.amount_incl_vat, l.amount_ex_vat,
    l.amount_vat, l.period_start, l.period_end
  from pennylane_invoice_line l
  join pennylane_invoice i on i.company_id = l.company_id and i.invoice_id = l.invoice_id
);--> statement-breakpoint
CREATE VIEW "public"."pennylane_customer_powerbi" AS (
  select company_id, customer_id, name, vat_number, synced_at
  from pennylane_customer
);
