-- Table finale des factures clients pour Power BI : mêmes lignes et mêmes champs que l'export CSV historique
-- (CustomerInvoices.csv) : une ligne par facture × ligne de facture × catégorie analytique, au moins une ligne
-- par facture (sans ligne ou sans catégorie : champs vides). Montants pondérés par la catégorie : filtrer sur
-- un seul groupe (809382 = code projet, 1891778 = Sales status), sinon chaque montant compte une fois par groupe.
CREATE VIEW "public"."pennylane_customer_invoice_powerbi" AS (
  select
    -- Facture (colonnes CSV : id, invoice_number, status, currency, paid, date, deadline, pdf_invoice_subject,
    -- customer.id, date paid).
    i.invoice_id, i.invoice_number, i.status, i.currency, i.paid, i.invoice_date, i.due_date,
    i.pdf_invoice_subject, i.customer_id, i.paid_date,
    -- Ligne (invoicelines_details.*).
    l.line_id, l.label as line_label, l.unit as line_unit, l.quantity as line_quantity,
    l.amount_incl_vat as line_amount_incl_vat, l.amount_ex_vat as line_amount_ex_vat,
    l.vat_rate as line_vat_rate, l.product_id as line_product_id,
    -- Catégorie (cat_details.weight, categories, cat_details.category_group.id).
    k.category_id, k.weight as category_weight, k.label as category_label, k.category_group_id, k.analytical_code,
    -- Compléments utiles au modèle.
    i.company_id, i.draft, i.credit_note, c.name as customer_name, c.payment_conditions,
    round(l.amount_ex_vat * coalesce(k.weight, 1), 2) as weighted_amount_ex_vat,
    round(l.amount_incl_vat * coalesce(k.weight, 1), 2) as weighted_amount_incl_vat
  from pennylane_invoice i
  left join pennylane_invoice_line l on l.company_id = i.company_id and l.invoice_id = i.invoice_id
  left join pennylane_invoice_category k on k.company_id = i.company_id and k.invoice_id = i.invoice_id
  left join pennylane_customer c on c.company_id = i.company_id and c.customer_id = i.customer_id
);;--> statement-breakpoint
-- Remplacées par la table finale (mêmes données) : vues des lignes, des catégories et lignes × catégories.
DROP VIEW IF EXISTS "public"."pennylane_invoice_line_category_powerbi";--> statement-breakpoint
DROP VIEW IF EXISTS "public"."pennylane_invoice_category_powerbi";--> statement-breakpoint
DROP VIEW IF EXISTS "public"."pennylane_invoice_line_powerbi";
