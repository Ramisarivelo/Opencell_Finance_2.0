# Factures Pennylane dans Neon

Copie des factures clients Pennylane (toutes : payées, en cours, avoirs, brouillons) dans Neon, tenue à jour
automatiquement. Aucun écran de l'application ne lit ces tables : elles servent aux rapports (Power BI connecté
directement à Neon).

## Tables

| Table | Contenu | Clé |
| --- | --- | --- |
| `pennylane_invoice` | une ligne par facture : numéro, statut, client, dates, montants TTC / HT / TVA / restant dû (devise de la facture), montants en euros, avoir, payée, réponse Pennylane complète (`raw`) | `company_id`, `invoice_id` |
| `pennylane_invoice_line` | lignes de facture : libellé, produit, quantité, prix unitaire, taux de TVA, montants, période (`imputation_dates`) | `company_id`, `line_id` |
| `pennylane_customer` | clients des factures : nom, n° de TVA | `company_id`, `customer_id` |
| `pennylane_invoice_sync` | état technique de la synchronisation (filigrane, exécution en cours, dernières statistiques) | `company_id` |

Jointures utiles :

- `pennylane_invoice_line.invoice_id` → `pennylane_invoice.invoice_id` ;
- `pennylane_invoice.customer_id` → `pennylane_customer.customer_id` ;
- avec Fact_Revenue : `pennylane_invoice.invoice_number` = « Invoice ID », `pennylane_invoice_line.line_id` =
  « Invoice Line ID ».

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
  factures modifiées ; un client n'est lu qu'une fois.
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
