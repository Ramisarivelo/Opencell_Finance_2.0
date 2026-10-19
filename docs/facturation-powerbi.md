# Base de facturation : publication Neon et actualisation Power BI

Étape 4 de `/facturation`, option « Générer et publier vers Power BI » : les lignes générées (les 30 colonnes de Revenue.xlsx, modifications de l'explorateur appliquées) sont enregistrées dans Neon, puis l'application demande l'actualisation du modèle sémantique Power BI qui lit Neon. La publication Neon réussit indépendamment de l'actualisation : en cas d'échec de l'actualisation, les données restent dans Neon et Power BI les affichera à sa prochaine actualisation réussie.

## Tables et vue Neon (migration `0005_billing_revenue_publication`)

- `billing_revenue_run` : une publication (identifiant généré par le navigateur, auteur Entra, mois de clôture, source `mrr_version` ou `import` + sha256, options, statut `pending` / `active` / `superseded`, nombre de lignes et de lignes modifiées, dates).
- `billing_revenue_line` : une ligne par ligne de prévision (`run_id` en cascade, `line_no`, `scenario`, les 30 colonnes typées, `edited`).
- `billing_revenue_active` (vue) : pour chaque mois de clôture × scénario, les lignes de la dernière publication `active`, avec les métadonnées de la publication. **C'est la seule relation à importer dans Power BI.** La vue est créée par la migration (instruction `CREATE VIEW` générée par Drizzle depuis `src/lib/db/schema/billing.ts`).

Règles : les blocs arrivent en `pending` (500 lignes par appel, rejouables) ; l'appel final « commit » vérifie le nombre de lignes, passe la publication en `active` et marque `superseded` l'éventuelle publication active du même mois, dans une seule transaction. Rien n'est jamais supprimé, hors publications `pending` abandonnées depuis plus d'un jour.

## À configurer dans Power BI

1. **Source de données du modèle** : connecteur PostgreSQL vers Neon (hôte `…neon.tech`, base, SSL obligatoire), table ou vue `billing_revenue_active`. Dans les paramètres du jeu de données (Identifiants de la source de données), saisir l'utilisateur en lecture seule ci-dessous (authentification de base). Une passerelle n'est pas nécessaire (source cloud publique).
2. **Droits de l'application Entra** (celle de `CLIENT_ID`) :
   - ajouter l'application comme **Membre** ou **Contributeur** de l'espace de travail du modèle (Gérer l'accès) ;
   - dans le portail d'administration Power BI > Paramètres du locataire > « Les principaux de service peuvent utiliser les API Power BI », activer l'option pour un groupe de sécurité qui contient l'application ;
   - sans cela l'API renvoie 403 et l'interface affiche cette consigne.
3. **Variables d'environnement** : `POWERBI_WORKSPACE_ID` (existante) et, si le modèle de facturation est un autre jeu de données que celui de Fact_Revenue, `POWERBI_BILLING_DATASET_ID` (UUID). À défaut, le jeu de données configuré `POWERBI_DATASET_ID` est utilisé.
4. **Quota** : une capacité partagée autorise 8 actualisations par 24 heures (48 en Premium). L'interface prévient avant publication et affiche un message explicite en cas de limite atteinte (HTTP 429 ou message de quota).

## Rôle Neon en lecture seule pour Power BI

À exécuter une fois par un administrateur Neon (mot de passe à générer et à ne stocker que dans les paramètres du jeu de données Power BI) :

```sql
CREATE ROLE powerbi_reader LOGIN PASSWORD '<mot de passe long généré>';
GRANT CONNECT ON DATABASE neondb TO powerbi_reader;       -- adapter le nom de la base
GRANT USAGE ON SCHEMA public TO powerbi_reader;
GRANT SELECT ON billing_revenue_active TO powerbi_reader;  -- la vue uniquement
-- Retards et FAE : toujours via des vues (migration 0008), jamais les tables brutes
GRANT SELECT ON overdue_payment_date_powerbi, overdue_correction_powerbi, fae_accrual_active TO powerbi_reader;
-- Les tables sous-jacentes n'ont pas besoin d'être lisibles : la vue appartient au propriétaire de la migration.
```

La vue étant exécutée avec les droits de son propriétaire, `powerbi_reader` ne voit ni les autres tables ni les lignes `pending` ou `superseded`. Pour auditer l'historique, créer une seconde vue dédiée plutôt que d'élargir ce rôle.

## Erreurs de l'actualisation gérées

| Code | Cause | Message de l'interface |
| --- | --- | --- |
| `NOT_CONFIGURED` | `TENANT_ID` / `CLIENT_ID` / `CLIENT_SECRET` absents | Power BI non configuré |
| `UNAUTHORIZED` (401) | secret client invalide | vérifier le secret Entra |
| `FORBIDDEN` (403) | l'application n'est pas Membre/Contributeur ou le locataire n'autorise pas les principaux de service | ajouter l'application à l'espace de travail |
| `NOT_FOUND` (404) | espace de travail ou jeu de données inconnu | vérifier les identifiants |
| `IN_PROGRESS` (409 / 400) | actualisation déjà en cours | elle est suivie |
| `QUOTA` (429) | limite quotidienne atteinte | réessayer plus tard, données déjà dans Neon |
| `NOT_REFRESHABLE` | jeu de données non actualisable par l'API | contrôler les identifiants de la source |

Le suivi interroge `GET …/refreshes?$top=5` toutes les 4 secondes et s'arrête à l'état final (`Completed`, `Failed`, `Disabled`, `Cancelled`) ou après 10 minutes ; `serviceExceptionJson` n'est jamais affiché brut (code et message tronqués, URL et secrets masqués).

## Essais locaux

`POWERBI_REFRESH_FAKE=1` simule la demande et le suivi (6 secondes) sans appeler Power BI. Le mode est ignoré si `VERCEL` est défini ou si `NODE_ENV=production`. Aucun test automatisé n'appelle l'API réelle (`fetch` simulé).
