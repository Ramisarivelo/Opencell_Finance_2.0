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
1891778 = Sales status (New, Upsell, Carry-over…). La vue `pennylane_invoice_line_category_powerbi` produit une
ligne par ligne de facture × catégorie avec les montants pondérés : **filtrer sur un seul groupe**
(`category_group_id`), sinon les montants sont comptés une fois par groupe.

Date de paiement (`paid_date`) : l'API ne donne pas de date de paiement ; c'est la date de la dernière
transaction bancaire rapprochée de la facture (`/matched_transactions`), lue pour les factures payées ou
partiellement payées. Nulle pour une facture marquée payée sans rapprochement bancaire.

Identifiants : `line_id` est l'identifiant de l'API v2 ; il diffère de l'`id` de l'export CSV Pennylane. Joindre
une source issue de l'export CSV sur le numéro de facture (`invoice_number`), pas sur l'identifiant de ligne.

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
4. Power BI : connecteur **Web** sur l'export HTTPS (`docs/powerbi-https.md`), jeux `pennylane_invoice`,
   `pennylane_invoice_line` et `pennylane_customer` ; ou, si le port 5432 est ouvert, connecteur PostgreSQL sur
   les vues `pennylane_invoice_powerbi`, `pennylane_invoice_line_powerbi` et `pennylane_customer_powerbi`
   (sans la colonne `raw`).
