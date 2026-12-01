# Factures Pennylane dans Neon

Copie des factures clients Pennylane (toutes : payées, en cours, avoirs, brouillons) dans Neon, tenue à jour
automatiquement. Aucun écran de l'application ne lit ces tables : elles servent aux rapports (Power BI connecté
directement à Neon).

## Tables

| Table | Contenu | Clé |
| --- | --- | --- |
| `pennylane_invoice` | une ligne par facture : numéro, statut, client, dates, montants TTC / HT / TVA / restant dû (devise de la facture), montants en euros, avoir, payée, réponse Pennylane complète (`raw`) | `company_id`, `invoice_id` |
| `pennylane_invoice_line` | lignes de facture : libellé, produit, quantité, prix unitaire, taux de TVA, montants, période (`imputation_dates`) | `company_id`, `line_id` |
| `pennylane_invoice_category` | catégories analytiques de la facture : libellé (code SU… / PS…, Sales status…), groupe, pondération `weight` | `company_id`, `invoice_id`, `category_id` |
| `pennylane_customer` | clients des factures : nom, n° de TVA, conditions de paiement, ville et pays de facturation | `company_id`, `customer_id` |
| `pennylane_invoice_sync` | état technique de la synchronisation (filigrane, exécution en cours, dernières statistiques) | `company_id` |

Jointures utiles :

- `pennylane_invoice_line.invoice_id` → `pennylane_invoice.invoice_id` ;
- `pennylane_invoice.customer_id` → `pennylane_customer.customer_id` ;
- avec Fact_Revenue : `pennylane_invoice.invoice_number` = « Invoice ID », `pennylane_invoice_line.line_id` =
  « Invoice Line ID ».

Analytique : Pennylane porte les catégories **au niveau de la facture** (l'API ne les donne pas par ligne) ;
chaque ligne hérite de la répartition, pondérée par `weight`. Groupes : 809382 = code projet (SU… / PS…),
1891778 = Sales status (New, Upsell, Carry-over…). La table finale (ci-dessous) produit une
ligne par ligne de facture × catégorie avec les montants pondérés : **filtrer sur un seul groupe**
(`category_group_id`), sinon les montants sont comptés une fois par groupe.

Date de paiement (`paid_date`) : comme l'export CSV historique (« date paid »), date du dernier paiement de la
facture (`/customer_invoices/:id/payments` : `date`, à défaut `paid_at`, à défaut `created_at`), lue pour les
factures payées ou partiellement payées. Nulle pour une facture non payée.

Identifiants : la colonne `id` de l'export CSV est l'identifiant de la **facture** (`invoice_id`), pas celui de
la ligne ; `line_id` n'a pas d'équivalent dans le CSV. Joindre une source issue du CSV sur `invoice_id` ou sur
`invoice_number`.

## Table finale pour Power BI

Les tables ci-dessus sont la copie de Pennylane tenue par la synchronisation (à garder). Power BI lit des vues :
la table finale, plus `pennylane_invoice_powerbi` (montants totaux, restant dû) et `pennylane_customer_powerbi`
(adresse) pour ce qu'elle ne contient pas.

`pennylane_customer_invoice_powerbi` (jeu d'export `customer_invoices`) reproduit `CustomerInvoices.csv` : une ligne
par facture × ligne × catégorie, au moins une ligne par facture.

| Colonne CSV | Colonne de la vue |
| --- | --- |
| `id` | `invoice_id` |
| `invoice_number`, `status`, `currency`, `paid` | idem |
| `date`, `deadline` | `invoice_date`, `due_date` |
| `pdf_invoice_subject` | idem |
| `customer.id` | `customer_id` |
| `date paid` | `paid_date` |
| `invoicelines_details.label`, `.unit`, `.quantity` | `line_label`, `line_unit`, `line_quantity` |
| `invoicelines_details.currency_amount`, `.currency_amount_before_tax` | `line_amount_incl_vat`, `line_amount_ex_vat` |
| `invoicelines_details.vat_rate`, `.product.id` | `line_vat_rate`, `line_product_id` |
| `cat_details.weight`, `categories`, `cat_details.category_group.id` | `category_weight`, `category_label`, `category_group_id` |

En plus : `line_id`, `category_id`, `analytical_code`, `customer_name`, `payment_conditions`, `draft`,
`credit_note`, montants pondérés `weighted_amount_ex_vat` / `weighted_amount_incl_vat`. Pas de filtre de période
(le CSV exportait de 2023 à 2030) : filtrer dans Power BI si besoin. Filtrer sur un seul groupe analytique.

## Vérifier le remplissage

```sql
select status, error, last_sync_at, last_stats->'failureCount' as echecs, last_stats->'failures' as detail
from pennylane_invoice_sync;
select count(*) filter (where lines_stale) as a_relire, count(*) filter (where lines_synced_at is null) as en_echec,
  count(*) as factures from pennylane_invoice;
select count(distinct invoice_id) as factures_avec_categories from pennylane_invoice_category;
```

`a_relire` > 0 : la synchronisation n'a pas fini (elle avance de quelques dizaines de factures par appel, toutes
les 15 minutes). Échecs de type `categories` ou `payments` : droits du jeton Pennylane sur ces ressources.

Montants en `numeric` (lus comme décimaux exacts). `invoice_id` est l'identifiant technique Pennylane,
`invoice_number` le numéro affiché.

## Synchronisation

Tâche planifiée Vercel toutes les 15 minutes (`vercel.json`) sur `GET /api/pennylane/invoices/sync`, protégée par
`CRON_SECRET` (Vercel l'envoie dans `Authorization: Bearer …`). Lecture seule côté Pennylane.

- **Premier passage** (ou resynchronisation complète) : toutes les factures ; en fin de passage, celles qui ne sont
  plus dans Pennylane sont retirées. Sur un gros historique, ce premier passage s'étale sur plusieurs appels :
  chaque appel travaille ~4 minutes puis reprend au même curseur 15 minutes plus tard.
- **Ensuite (incrémental)** : factures créées ou modifiées depuis le dernier passage (filtre `updated_at`, marge de
  5 minutes), suppressions lues dans `/changelogs/customer_invoices`. Les lignes ne sont relues que pour les
  factures modifiées ; un client n'est lu qu'une fois (tous les clients sont relus lors d'une
  resynchronisation complète).
- **Resynchronisation complète manuelle** : `POST /api/pennylane/invoices/sync` avec `{"full": true}` par un
  éditeur connecté, à rappeler tant que la réponse indique `"complete": false`.

Suivi : `select status, error, last_sync_at, last_stats from pennylane_invoice_sync;`

## Mise en service

1. Appliquer la migration des quatre tables (intégrateur : `pnpm db:generate`, puis déploiement — le build lance
   `scripts/migrate.mjs`).
2. Dans Vercel, définir `CRON_SECRET` (32 caractères au moins), en plus des variables Pennylane déjà présentes
   (`PENNYLANE_API_TOKEN`, `PENNYLANE_COMPANY_ID`).
3. Déployer : la tâche planifiée apparaît dans Vercel › Settings › Cron Jobs.
4. Power BI : connecteur **Web** sur l'export HTTPS (`docs/powerbi-https.md`), jeu `customer_invoices` (table
   finale) ; au besoin `pennylane_invoice` (montants totaux, restant dû) et `pennylane_customer` (adresse). Si le
   port 5432 est ouvert : connecteur PostgreSQL sur les vues `pennylane_customer_invoice_powerbi`,
   `pennylane_invoice_powerbi` et `pennylane_customer_powerbi`.
