# Cut-off : PCA, FAE et accruals Power BI

Ce document décrit le module « Écritures de cut-off » (`/cut-off`) : PCA, FAE, AAE. Les sections CCA et FNP, ainsi que tout import de fichier Excel ou CSV, ont été retirés : les données viennent de Pennylane ou de la saisie dans la grille.

Principe général :

| Type | Source des lignes | But |
|---|---|---|
| PCA | factures clients Pennylane (API v2) | **contrôle** des chiffres que Power BI recalcule seul, puis **génération de l’écriture PCA** du mois dans Pennylane |
| FAE | grand livre Pennylane (dernière FAE) ou saisie | générer l’écriture FAE du mois dans Pennylane, **et** valider les accruals lus par Power BI |
| AAE | saisie dans la grille | inchangé : exports Excel, brouillon, simulation locale |

Dans tous les cas : mois de clôture au choix, brouillon enregistré en base avec verrouillage optimiste, exports Excel générés dans le navigateur.

---

## 1. Comment l’extraction PCA se passe-t-elle et quels retraitements sont faits ?

C’est le port TypeScript de `legacy/opencell/integrations/pennylane/{pca_loading,pca_lines,pca_period_parser,pca_read_cache}.py` et `legacy/opencell/cutoff/pca*.py` (code : `src/lib/integrations/pennylane/cutoff-pca/` et `src/modules/cutoff/pca/`). Les règles métier sont conservées à l’identique ; seule la façon de lire l’API a changé (§ 1.8).

### 1.1 Appels API (lecture seule)

1. `GET /me` : vérifie que le jeton appartient à la société configurée.
2. `GET /customer_invoices` (pages de 100, curseur) : en-têtes de factures clients. **Aucune ligne n’y figure.**
3. `GET /customer_invoices/{id}/invoice_lines` : les lignes de chaque facture. Le PCA se détermine **au niveau de la ligne**, jamais de la facture.
4. `GET /customer_invoices/{id}/categories` (puis `GET /categories/{id}` et `GET /category_groups/{id}`, mis en cache) : l’affectation analytique, **seulement** pour les factures qui ont encore une ligne candidate au PCA.
5. `GET /customers` (filtre `id in [...]`, par lots de 100) : le nom du client, seulement pour les factures candidates dont l’en-tête ne porte pas le nom.
6. `GET /changelogs/customer_invoices` : sert à valider les entrées de cache anciennes (§ 1.8).

Seules les factures clients sont lues ; les pièces fournisseurs, les brouillons (`draft`) et les factures postérieures à la clôture sont écartés.

### 1.2 Montant de la ligne

Le HT vient **uniquement de la ligne**, dans l’ordre `currency_amount_before_tax`, `amount_excl_tax`, `line_amount_excl_tax`, `net_amount`. Jamais le TTC, jamais le total de la facture, jamais le prix unitaire. Une ligne est mise en quarantaine si : aucun champ HT, champs HT contradictoires (écart > 0,01), devise absente ou différente de l’EUR, ou HT incohérent avec TTC − TVA de la ligne (lorsque les deux existent).

### 1.3 Période : lecture de la période de prestation

Trois sources, par ordre de priorité :

1. `imputation_dates` de la ligne (début / fin) ;
2. le libellé de la ligne (`invoicelines_detailslabel`, `details_label`, `label`, `description`) : la période est le texte **après le premier `|`** (« Licence Cloud | du 01/07/2026 au 30/06/2027 »). Un mois seul (« Août 2026 ») est reconnu comme mensuel, sans dates ; sinon il faut exactement **deux dates complètes** (`JJ/MM/AAAA` ou `AAAA-MM-JJ`) ;
3. la règle d’abonnement `billing_recurring_rule`, seulement si la ligne ne porte aucune période lisible (mensuel = exclu ; trimestriel / semestriel / annuel sans dates de service = quarantaine, jamais de bornes inventées).

La périodicité se déduit du nombre de mois : période calendaire (1er au dernier jour du mois) mesurée en mois couverts, sinon durée inclusive / 30,4375 jours arrondie. 1 = mensuel, 3 = trimestriel, 6 = semestriel, 12 = annuel, autre = « durée personnalisée » (`custom`, retenue pour contrôle). Si la ligne dit « non mensuel » et l’abonnement « mensuel » (ou l’inverse), un conflit est signalé et la ligne reste candidate.

### 1.4 Statut précoce et exclusions

Pour chaque ligne (avant tout appel analytique) :

- **mensuelle** → exclue du PCA ;
- **terminée** (date de fin ≤ clôture) → exclue, tracée comme « période terminée à la clôture : aucun PCA restant » ;
- tout le reste → **candidate**.

### 1.5 Quarantaine des lignes illisibles

Rien n’est classé en silence. Sont mises en **quarantaine** (affichées avec leur motif, sans entrer dans le PCA) :

- période absente, incomplète, invalide (« aucun intervalle de deux dates complet », « date invalide », « date de fin antérieure au début ») ;
- périodicité non reconnue ;
- champ bloquant manquant : client absent, HT absent ou invalide, **compte de produit hors {706, 7069}**.

Une quarantaine n’implique pas l’absence de PCA : c’est une alerte à traiter en complétant les dates de prestation dans Pennylane puis en relançant l’extraction. L’analytique manquant ou ambigu est un avertissement non bloquant (jamais inventé).

### 1.6 Analytique

Le code analytique est la catégorie de la famille **« Destination P&L »** (ou « P&L ») : le libellé de la catégorie est le code métier (= Long code de Fact_Revenue). Un code porté directement par la ligne prime. Il faut exactement une affectation P&L de poids 1 ; sinon avertissement (« Plusieurs affectations P&L », « Répartition P&L partielle »…), cellule vide.

### 1.7 Calculs et écriture (moteur PCA, `src/modules/cutoff/pca/`)

Pour chaque ligne retenue (`Date début`, `Date fin`, `Montant HT`) :

- `Jours` = fin − début + 1 (calendaires, bornes incluses) ;
- jours écoulés à la clôture, bornés à la période (0 si la période commence après la clôture, tous les jours si elle est finie) ;
- `CA P/L` = HT × écoulés / jours, **arrondi demi loin de zéro au centime** (une seule division décimale, `Decimal`, jamais de flottant) ;
- **`PCA bilan` = HT − CA P/L** (par différence : l’identité HT = CA P/L + PCA bilan tient au centime près) ; `Prorata` = écoulés / jours à 4 décimales.

Validations (P1 à P13, P15 : `pca/validation.ts`) : client, HT numérique, compte autorisé, dates valides et ordonnées, doublon exact (bloquant), numéro de facture absent ou multiple, facture datée après la clôture, contrôle HT = CA P/L + PCA bilan, etc. Un contrôle bloquant interdit l’export et la génération.

**Écriture** (journal `SIT`, date = fin du mois de clôture, pièce `PCA <mois>`), deux blocs :

1. **Débit** du compte de produit **de la ligne** (706 ou 7069 : les comptes sont **séparés par ligne, pas fusionnés**) pour le `PCA bilan`, avec la catégorie analytique « Destination P&L / code ». Libellé de ligne : 7 premiers caractères du client + numéro de facture ;
2. **Crédit du compte 4871** (PCA au bilan) du même montant, ligne par ligne.

Les lignes à PCA nul sont omises. Contrôle d’équilibre au centime (débit total = crédit total), 2 à 1 000 lignes non nulles, aucun débit et crédit simultané. Le plan Pennylane (`cutoff-publishing.ts`) vérifie ensuite que les comptes existent et sont actifs, que la catégorie est unique, que le journal SIT existe, et refuse des lignes identiques avec des catégories différentes.

### 1.8 Ce qui change dans le nouvel enchaînement

| | Avant | Maintenant |
|---|---|---|
| Liste des factures | **toutes** les factures clients, filtrées côté client après lecture | filtre serveur : `date ≤ clôture` **et** `date ≥ clôture − N mois` (36 par défaut, réglable 12 à 60 ou sans limite), car une période de prestation dépasse rarement 36 mois |
| Lecture des lignes | une facture après l’autre, 15 appels / 20 s par lot | jusqu’à **6 appels en vol**, cadencés à 5 requêtes/s (marge sous la limite documentée de 25 appels / 5 s), reprise sur 429 par le client puis par la cadence |
| Clients | 1 appel par client distinct | 1 appel par lot de 100 identifiants (filtre `in`), repli sur appel unitaire si le filtre est refusé |
| Analytique | par facture | idem, mais seulement les factures à ligne candidate, référentiels `/categories/{id}` dédoublonnés entre appels concurrents |
| Cache | aucun en base | cache Neon (`pennylane_read_cache`, une ligne par facture) : entrée < 10 min servie telle quelle ; entre 10 min et 24 h, **réutilisée si le changelog ne signale aucune modification** (l’analytique est relue) ; empreinte de l’en-tête comparée ; au-delà, relue |
| Reprise | état lourd dans le job | état léger (en-têtes + liste des factures traitées) ; le détail vit dans le cache ; lots d’environ 25 s, `maxDuration` 300 s par route |
| Interface | message texte | barre de progression (factures chargées / total, appels cumulés, factures servies par le cache), bouton d’arrêt, reprise après erreur |
| But | grille + export | **contrôle** (Power BI recalcule le PCA) puis génération de l’écriture (§ 3) |

### 1.9 Nombre d’appels

Pour *N* factures dans la fenêtre :

```
appels = 1 (/me)
       + ⌈N / 100⌉                         liste des factures
       + Σ ⌈lignes_i / 100⌉  (≈ N)         une page de lignes par facture
       + E                                 catégories : factures qui ont encore une ligne candidate
       + K + G                             détails de catégories et de familles analytiques distincts (cache)
       + ⌈C / 100⌉                         clients distincts à résoudre
       + 1 (si entrées de cache anciennes) changelog
       − 2 × H                             H = factures servies par le cache (lignes + catégories)
```

Mesure sur le jeu de développement (120 factures, 25 lignes retenues) : `1 + 2 + 120 + 45 + 5 + 1 + 1 = 175` appels. Avant : liste complète sans filtre, puis le même nombre de lignes et de catégories mais lus **un par un**, et un appel par client distinct. Seconde extraction dans les 10 minutes : la liste et les clients seulement, **0 ligne ni catégorie relue** (cache).

Le débit est borné par la limite Pennylane (≈ 5 appels/s) : compter environ 1,5 minute par 300 factures. Une extraction de 3 000 factures dure donc une quinzaine de minutes, en une trentaine de lots visibles dans la barre de progression, et se **reprend** en cas d’interruption.

---

## 2. Écriture PCA / FAE dans Pennylane

Ordre imposé : **extraire → calculer → contrôler l’existant → générer → publier**.

1. **Contrôle d’existence (bloquant).** Avant toute génération, le serveur lit le grand livre Pennylane pour la clôture :
   - `GET /ledger_entries` filtré sur `date = fin de mois` et le journal SIT : une écriture dont le libellé / n° de pièce suit la convention `Opencell PCA AAAA-MM` / `OPENCELL-PCA-AAAA-MM`, ou contient le mot PCA (FAE pour la FAE) ;
   - `GET /ledger_entry_lines` filtré sur la date, le journal et les comptes caractéristiques : **4871 au crédit** (PCA) ; **4181 au débit, 706 et 44587 au crédit** (FAE). Le sens est vérifié : le débit 706 d’un PCA n’est pas pris pour une FAE.
   - Résultat : id, date, libellé, pièce, montant (total des crédits), motif de reconnaissance et lien vers Pennylane. S’il y a une écriture, une **alerte rouge bloque** « Générer » et « Publier ».
   - Le **registre d’idempotence** (`pennylane_publication`, scope = société | type | date) bloque aussi : publication terminée = republication interdite ; envoi `pending` = résultat incertain, à vérifier ; `created` = reprise possible sans recréer.
   - Le contrôle **échoue fermé** : si Pennylane est injoignable ou non configuré, la génération est bloquée.
2. **Génération.** Toujours recalculée côté serveur depuis le **brouillon enregistré** (le navigateur n’envoie aucune ligne comptable). Elle refuse les contrôles bloquants et les écritures déséquilibrées. L’aperçu montre l’en-tête (journal, date, pièce, libellé), les lignes (compte, libellé, débit, crédit, catégorie), l’équilibre et la **charge utile JSON exacte** (identifiants Pennylane résolus des comptes, du journal ; catégories analytiques à affecter ensuite).
3. **Publication.** Garde-fous inchangés (`validatePennylaneConfig(…, true)`) : lecture seule, simulation, production non autorisée. Tant qu’un garde-fou interdit l’écriture, « Simuler la publication » **n’envoie rien**, affiche la charge utile, donne le motif et journalise une simulation (`audit_log`). Quand l’écriture est autorisée, une confirmation est demandée puis la publication se fait par étapes bornées avec barre de progression (création, vérification des lignes, affectation analytique ligne par ligne), jamais deux `POST` pour une même clôture.

Pièce : `OPENCELL-<TYPE>-<AAAA-MM>`, libellé : `Opencell <TYPE> <AAAA-MM>`.

---

## 3. FAE

La FAE se génère **de zéro** (grille vide), **à partir de la FAE de la clôture elle-même** (« Voir la FAE de cette clôture » : lecture seule du grand livre à la fin du mois choisi, possible même si l’écriture existe déjà) ou **à partir de la FAE précédente** :

- *Détection* : pour chacun des 36 mois précédant la clôture (six mois à la fois, trois sondes simultanées), un appel `ledger_entry_lines` d’une ligne sur les comptes 4181 / 44587 du journal SIT à la fin de ce mois. La fin de mois la plus récente trouvée est la FAE précédente (on ne sonde pas les mois postérieurs).
- *Chargement* : les lignes 706 (crédit), 4181 (débit) et 44587 (crédit) de cette date. Une ligne de la grille par crédit 706 : `Client` et période lus dans le libellé « prestation \ période \ client », `Code analytique` = catégorie Destination P&L unique (lue par ligne, en parallèle), `TVA %` = TVA 44587 / HT 706 de la même écriture et du même libellé. Un champ non lisible reste vide avec un motif (« saisie obligatoire avant génération »).
- Le total HT / TVA / TTC du grand livre est affiché en **contrôle** ; l’utilisateur ajuste ensuite la grille.

Même mécanisme de blocage que le PCA si une FAE existe déjà pour la clôture : **seule la génération de l’écriture est bloquée**. La lecture des données Pennylane (extraction PCA, chargement d’une FAE du grand livre, accruals Power BI) reste possible quelle que soit la clôture, et peut remplacer une grille déjà remplie (le brouillon n’est modifié qu’à l’enregistrement). La FAE comporte trois blocs d’écriture : crédit des produits (706) avec la catégorie, débit 4181 (TTC), crédit 44587 (TVA, omis si nul).

### Accruals Pennylane → table `fae_accrual` (Power BI)

La base Power BI se génère **à partir des accruals Pennylane** (les lignes FAE du grand livre à la fin du mois de clôture, lues comme au § 3), **quelle que soit la situation** : brouillon vide ou non enregistré, contrôles bloquants, écriture FAE déjà présente ou absente dans Pennylane. Le gabarit de référence est le classeur `Accruals.xlsx` (feuilles « Accruals - Pennylane » → « Accruals - Powerbi »).

Pour chaque ligne 706 du grand livre :

- client, libellé, code analytique, période, HT et taux de TVA comme au chargement de la grille (TVA = HT × taux, arrondie au centime) ; client facturé, code court, projet et catégories repris de Fact_Revenue (Long code, puis End customer) ;
- **date de facturation** : par défaut la **fin du mois qui suit la clôture** (clôture 2026-09 → 31/10/2026), modifiable pour toutes les lignes ou ligne par ligne ;
- **date de paiement prévue** = date de facturation + délai estimé depuis Fact_Revenue : médiane du client à partir de cinq factures payées, sinon médiane de la catégorie (`Revenue category`) à partir de cinq observations, puis médiane globale (repli signalé). Pennylane et Legacy sont inclus ; chaque facture ne compte qu'une fois et aucun paiement postérieur à la date d'arrêté n'est utilisé. Sans historique admissible, la date reste vide. Modifiable ligne par ligne.

« Générer la base Power BI » relit le grand livre côté serveur (le navigateur n’envoie que les dates) et écrit une ligne par accrual dans `fae_accrual`, dans une transaction (verrou consultatif par mois). **Régénérer un mois marque les lignes actives précédentes `superseded` (jamais supprimées) et insère le nouveau jeu `active`.** « Exporter en Excel » produit les deux feuilles du gabarit. Power BI lit la vue **`fae_accrual_active`** (`status = 'active'`, colonnes ci-dessous sans `status`, `superseded_at` ni `superseded_by_validation_id`). Le rôle Power BI n’a aucun droit sur la table `fae_accrual` elle-même (voir `docs/facturation-powerbi.md`) :

```sql
SELECT * FROM fae_accrual_active;                              -- accruals courants, tous mois
SELECT * FROM fae_accrual_active WHERE closing_month = '2026-09';
```

| Colonne | Type | Signification |
|---|---|---|
| `id` | uuid | identifiant de ligne |
| `validation_id` | uuid | une validation = un identifiant, partagé par ses lignes |
| `closing_month` | text `AAAA-MM` | mois de clôture |
| `accrual_date` | date | fin du mois de clôture (date d’accrual de Fact_Revenue) |
| `end_customer` | text | End customer = client de la ligne FAE |
| `billable_customer` | text | Billable customer repris de Fact_Revenue (Long code puis End customer), vide si inconnu |
| `invoice_label` | text | libellé de facture / de prestation |
| `long_code` | text | code analytique Pennylane (Destination P&L) = Long code de Fact_Revenue |
| `short_code`, `project`, `revenue_category`, `revenue_sub_category` | text | repris de la facture Fact_Revenue la plus récente de même Long code (sinon même End customer) |
| `base_amount_ex_vat` | numeric(18,2) | HT |
| `vat_rate` | numeric(9,6) | taux de TVA en ratio (0,2 = 20 %) |
| `amount_vat` | numeric(18,2) | TVA |
| `amount_inc_vat` | numeric(18,2) | TTC |
| `currency` | text | `EUR` |
| `period_start_date`, `period_end_date` | date | période de prestation de la ligne, si connue |
| `invoice_date` | date | date de facturation prévue (défaut : fin du mois suivant la clôture) |
| `payment_delay_days` | integer | délai moyen de paiement du client utilisé (jours), vide si inconnu |
| `date_payment_expected` | date | date de paiement prévue (facturation + délai, ou saisie) |
| `account` | text | compte de produit (706) |
| `source` | text | ligne source du grand livre Pennylane (« Pennylane AAAA-MM-JJ / ligne N ») |
| `line_no` | integer | position dans le jeu généré (1 = première) |
| `status` | text | `active` ou `superseded` |
| `validated_by`, `validated_at` | text, timestamptz | utilisateur (e-mail Entra) et horodatage |
| `superseded_at`, `superseded_by_validation_id` | timestamptz, uuid | renseignés quand une validation ultérieure remplace la ligne |
| `source_draft_revision` | integer | 0 : généré depuis le grand livre Pennylane (les validations antérieures portent la révision du brouillon validé) |

Index : `(closing_month, status)` et `validation_id`. Aucune valeur n’est inventée : un attribut Fact_Revenue inconnu reste vide.

---

## 4. Développement local sans jeton Pennylane

`scripts/dev-pennylane/` contient un **faux Pennylane** (jamais importé par l’application, jamais déployé : il refuse de démarrer sans `MOCK_PENNYLANE=1` et sur Vercel) :

```sh
MOCK_PENNYLANE=1 node scripts/dev-pennylane/server.mjs          # port 4010 ; MOCK_RATE_LIMIT=1 simule les 429
# .env.local
PENNYLANE_BASE_URL=http://127.0.0.1:4010/api/external/v2
PENNYLANE_API_TOKEN=mock
PENNYLANE_COMPANY_ID=mock-company
```

Jeu de données : 120 factures clients (annuelles, semestrielles, trimestrielles, mensuelles, terminées, sans période) ; une PCA et une FAE déjà publiées au 31/08/2026, une FAE au 31/07/2026. Mois de clôture 2026-09 : libre (génération, simulation) ; 2026-08 : alerte bloquante PCA et FAE. Les mêmes données alimentent les tests Vitest.

## 5. Tests

`pnpm test` : extraction PCA (filtre serveur, quarantaine, nombre d’appels, parallélisme borné, reprise par lots, cache), contrôle d’existence PCA / FAE, détection de la FAE précédente, grille FAE depuis le grand livre, règle de blocage (registre, écriture distante, échec fermé), génération de la charge utile, publication idempotente et garde-fous, accruals (remplacement à la revalidation, validations concurrentes). Les anciens tests CCA, FNP et import ont été supprimés ; les tests PCA / AAE / FAE de calcul, validation, journal et export sont conservés.

## 6. Limites connues

- Le gabarit de lien vers l’écriture Pennylane (`ledgerEntryUrl`) est une hypothèse d’interface à confirmer sur le tenant ; l’API peut fournir `public_url`, utilisé s’il existe.
- La limite de débit (25 appels / 5 s) et les filtres `date`, `journal_id`, `ledger_account_id`, `id in` sont ceux de la documentation Pennylane v2 et du port Python ; ils n’ont pas pu être confrontés à un tenant réel (aucun jeton local).
- PCA : un HT négatif (avoir) est refusé à la publication (montants comptables positifs, comme avant) ; le sens inverse reste à définir avec la comptabilité.
- AAE : pas de publication Pennylane (export Excel et simulation locale seulement).
- Une extraction de plusieurs milliers de factures est limitée par le débit Pennylane, pas par le serveur.

## 7. Langues de l’interface (anglais par défaut, français)

Les textes du module sont dans `src/i18n/messages/{en,fr}/cutoff.json` (espace de noms `cutoff`). Principes :

- **Contrôles** : les moteurs gardent leur message français et émettent un `code` (P1…, V1…, A1…) et des `params` ; l’interface affiche `validation.<code>` dans la langue choisie (`ui/localize.ts`, `problemMessage`).
- **Phrases libres des intégrations** (erreurs Pennylane, motifs de quarantaine, avertissements d’analytique, lignes du grand livre) : stockées et testées en français, traduites à l’affichage par motif connu (`localizeMessage`, `localizeReason`) ; un texte inconnu reste en français plutôt que d’être perdu.
- **Blocages de l’existant** : `EntryCheck.blockers` (code + paramètres) en plus de `messages` (français).
- **Non traduit, volontairement** : libellés d’écriture, numéros de pièce (`OPENCELL-PCA-2026-09`), libellés « PCA m », codes journal, numéros de compte, catégories analytiques, charge utile JSON, noms de feuilles (`<TYPE>_Input`, `<TYPE>_Ecriture`) et en-têtes des exports Excel, clés métier des colonnes (`Montant HT`…) qui identifient les données du brouillon. Seul l’en-tête affiché dans la grille est traduit (`columns.*`).
- Montants, dates et mois suivent la langue via `useFormat()`.
