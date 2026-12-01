# Power BI en HTTPS (port 443) : export des vues

Quand le réseau bloque le port PostgreSQL **5432** (le connecteur « PostgreSQL » de Power BI Desktop expire alors, même sur `SELECT current_user`), Power BI peut lire les mêmes données par HTTPS avec le connecteur **Web**.

`GET https://<domaine>/api/powerbi/data/<jeu>` renvoie une page de lignes en JSON. Lecture seule, liste blanche de vues.

| Jeu (`<jeu>`) | Vue lue | Contenu |
| --- | --- | --- |
| `billing_revenue_active` | `billing_revenue_active` | Base de facturation publiée (voir `docs/facturation-powerbi.md`) |
| `overdue_payment_date` | `overdue_payment_date_powerbi` | Dates de paiement attendues par ligne de facture (voir `docs/retards-powerbi.md`) |
| `overdue_correction` | `overdue_correction_powerbi` | Date retenue par facture |
| `fae_accrual` | `fae_accrual_active` | Accruals FAE actifs (voir `docs/cutoff-pca-fae.md`) |
| `end_customer` | `end_customer_powerbi` | Clients finaux : statut, code court (trigramme), groupe, pays, client facturé principal (voir `docs/base-clients.md`) |
| `billable_customer` | `billable_customer_powerbi` | Clients facturés : dénomination légale, identifiant Pennylane, pays, TVA, régime, délai de paiement déclaré |
| `billing_line` | `billing_line_powerbi` | Lignes de facturation : client final, client facturé effectif, codes (court, long, projet), produit, périodicité, première facturation, TVA et délai effectifs |
| `pennylane_invoice` | `pennylane_invoice_powerbi` | Factures clients Pennylane (copie dans Neon) : numéro, statut, client, dates, montants, restant dû (voir `docs/pennylane-invoices.md`) |
| `pennylane_invoice_line` | `pennylane_invoice_line_powerbi` | Lignes des factures Pennylane, avec le numéro de facture |
| `pennylane_customer` | `pennylane_customer_powerbi` | Clients des factures Pennylane : nom, n° de TVA, conditions de paiement, ville et pays de facturation |
| `customer_invoices` | `pennylane_customer_invoice_powerbi` | **Table finale** des factures clients, mêmes champs que `CustomerInvoices.csv` (facture × ligne × catégorie, montants pondérés) |
| `pennylane_invoice_category` | `pennylane_invoice_category_powerbi` | Catégories analytiques des factures Pennylane : libellé, groupe, pondération |
| `pennylane_invoice_line_category` | `pennylane_invoice_line_category_powerbi` | Lignes × catégories (comme l'export CSV analytique), montants pondérés ; filtrer sur un groupe |

## Accès : jeton porteur

- Variable d'environnement Vercel **`POWERBI_EXPORT_TOKEN`** (au moins 32 caractères ; `openssl rand -hex 32`). Absente : le point d'accès est désactivé (HTTP 503 `EXPORT_DISABLED`).
- Chaque appel envoie `Authorization: Bearer <jeton>`. Sans jeton ou avec un mauvais : HTTP 401. Le jeton est comparé en temps constant.
- **Exception volontaire** à la règle « chaque route API commence par `requireUser()` » : Power BI n'a pas de session Microsoft. Le point d'accès n'expose que les vues de la liste blanche, jamais un nom de table fourni par l'appelant.
- Rotation : changer la variable dans Vercel, redéployer, puis mettre à jour le paramètre `Jeton` dans Power BI.
- Le premier appel de chaque lecture (`offset=0`) est tracé dans `audit_log` (acteur `powerbi-export`).

## Domaine à utiliser

Utiliser le **domaine de production** par lequel on ouvre l'application (domaine personnalisé), pas une adresse `*.vercel.app` de déploiement ou d'alias : avec « Vercel Authentication » (protection des déploiements), celles-ci répondent par une redirection (HTTP 302) vers la connexion Vercel, que Power BI ne peut pas suivre.

Si le domaine de production est lui aussi protégé, créer dans Vercel (Settings → Deployment Protection → **Protection Bypass for Automation**) un secret, et l'envoyer dans l'en-tête `x-vercel-protection-bypass` : ajouter `#"x-vercel-protection-bypass" = Contournement` aux `Headers` de la requête ci-dessous (paramètre texte `Contournement`).

## Réponse

```json
{ "dataset": "overdue_correction", "offset": 0, "count": 34, "rows": [ { "company_id": "…", "expected_date": "2026-10-01", "revision": 1, "updated_at": "2026-10-15T18:50:29.075+00:00" } ], "next": null }
```

- Pagination : `?offset=<n>&limit=<m>` (défaut `limit` = 2000, maximum 5000). `next` donne le `offset` suivant, `null` à la dernière page. Garder la valeur par défaut pour la facturation (≈ 1 Ko par ligne) : une page de plus de 4 Mo est refusée (HTTP 413 `PAGE_TOO_LARGE`, Vercel limite les réponses à 4,5 Mo).
- Dates en texte `AAAA-MM-JJ` (aucun décalage de fuseau), horodatages en ISO 8601 UTC, montants en nombres, colonnes dans l'ordre de la vue.
- Erreurs : 400 `BAD_PAGE`, 404 `UNKNOWN_DATASET`, 503 `VIEW_MISSING` (migrations non appliquées), 500 `EXPORT_FAILED`.

## Requête Power Query (Power BI Desktop et service)

Créer d'abord deux **paramètres** texte : `Jeton` (pour ne pas écrire le jeton dans la requête) et `Domaine` (adresse de production, par exemple `https://finance.exemple.com`, sans `/` final), puis **Obtenir les données → Requête vide → Éditeur avancé** :

```m
let
    Jeu = "overdue_correction",
    Page = (offset as number) =>
        Json.Document(
            Web.Contents(
                Domaine,
                [
                    RelativePath = "api/powerbi/data/" & Jeu,
                    Query = [offset = Text.From(offset)],
                    Headers = [Authorization = "Bearer " & Jeton]
                ]
            )
        ),
    Pages = List.Generate(
        () => Page(0),
        each _ <> null,
        each if [next] = null then null else Page([next]),
        each [rows]
    ),
    Lignes = List.Combine(Pages),
    Table = if List.IsEmpty(Lignes) then #table({}, {}) else Table.FromRecords(Lignes)
in
    Table
```

- Les dates arrivent en texte : les typer ensuite (`Table.TransformColumnTypes(Table, {{"expected_date", type date}}, "fr-FR")`, ou `Date.FromText`).
- Source de données : authentification **Anonyme** (le jeton est dans l'en-tête). Dans le service Power BI, la même source s'actualise dans le cloud sans passerelle.
- Le nom d'hôte reste fixe et le chemin passe par `RelativePath` : c'est ce qui permet l'actualisation planifiée dans le service.
- Pour un autre jeu, changer `Jeu` (une requête par jeu).
