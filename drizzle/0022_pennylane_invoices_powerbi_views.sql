-- Vues Power BI des factures Pennylane (même principe que 0008 : le rôle `powerbi_reader` n'a de droits que
-- sur des vues). Sans la réponse brute `raw` ni les colonnes techniques de synchronisation.
-- Reprise depuis `raw` des champs ajoutés par la migration précédente ; factures marquées à relire pour
-- récupérer catégories analytiques et date de paiement au prochain passage de la synchronisation.
-- Les trois premières vues ont pu être créées par l'ancienne 0021 (PR #38, déployée seule) : recréées ici
-- avec les nouvelles colonnes.
DROP VIEW IF EXISTS "public"."pennylane_invoice_powerbi";--> statement-breakpoint
DROP VIEW IF EXISTS "public"."pennylane_invoice_line_powerbi";--> statement-breakpoint
DROP VIEW IF EXISTS "public"."pennylane_customer_powerbi";--> statement-breakpoint
UPDATE "pennylane_invoice" SET "pdf_invoice_subject" = nullif(trim("raw"->>'pdf_invoice_subject'), ''), "lines_stale" = true;--> statement-breakpoint
UPDATE "pennylane_customer" SET
  "payment_conditions" = nullif(trim("raw"->>'payment_conditions'), ''),
  "billing_city" = nullif(trim("raw"->'billing_address'->>'city'), ''),
  "billing_country" = nullif(trim("raw"->'billing_address'->>'country_alpha2'), '');--> statement-breakpoint
CREATE VIEW "public"."pennylane_invoice_powerbi" AS (
  select i.company_id, i.invoice_id, i.invoice_number, i.label, i.status, i.draft, i.credit_note, i.paid,
    i.paid_date, i.customer_id, c.name as customer_name, c.payment_conditions, i.currency, i.exchange_rate,
    i.invoice_date, i.due_date, i.amount_incl_vat, i.amount_ex_vat, i.amount_vat, i.remaining_incl_vat,
    i.amount_incl_vat_eur, i.amount_vat_eur, i.credited_invoice_id, i.external_reference,
    i.pdf_invoice_subject, i.pennylane_created_at, i.pennylane_updated_at, i.archived_at, i.synced_at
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
  select company_id, customer_id, name, vat_number, payment_conditions, billing_city, billing_country, synced_at
  from pennylane_customer
);--> statement-breakpoint
CREATE VIEW "public"."pennylane_invoice_category_powerbi" AS (
  select k.company_id, k.invoice_id, i.invoice_number, k.category_id, k.label, k.weight, k.category_group_id,
    k.analytical_code
  from pennylane_invoice_category k
  join pennylane_invoice i on i.company_id = k.company_id and i.invoice_id = k.invoice_id
);--> statement-breakpoint
-- Une ligne par ligne de facture × catégorie (comme l'export CSV analytique), montants pondérés par `weight`.
-- Ligne sans catégorie : une seule ligne, catégorie vide, montants non pondérés.
CREATE VIEW "public"."pennylane_invoice_line_category_powerbi" AS (
  select l.company_id, l.invoice_id, i.invoice_number, l.line_id, l.label, l.vat_rate, l.currency,
    l.amount_ex_vat, l.amount_incl_vat, k.category_id, k.label as category_label, k.category_group_id,
    k.analytical_code, coalesce(k.weight, 1) as weight,
    round(l.amount_ex_vat * coalesce(k.weight, 1), 2) as weighted_amount_ex_vat,
    round(l.amount_incl_vat * coalesce(k.weight, 1), 2) as weighted_amount_incl_vat
  from pennylane_invoice_line l
  join pennylane_invoice i on i.company_id = l.company_id and i.invoice_id = l.invoice_id
  left join pennylane_invoice_category k on k.company_id = l.company_id and k.invoice_id = l.invoice_id
);
