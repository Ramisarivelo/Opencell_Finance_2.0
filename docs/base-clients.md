# Base clients (module « Clients »)

Source unique des **clients finaux**, des **clients facturés** et des **lignes de facturation** (MRR et PS). Elle
alimente la création des lignes MRR / PS, la Base de facturation (en lieu et place des compléments de « Points à
compléter »), le cut-off FAE et Power BI.

Écran : `/clients` (section « Données »). Lecture pour tous, écriture pour les rôles éditeur et administrateur.
Code : `src/modules/clients/` (cœur métier pur dans `core/`, accès base dans `server/`, interface dans `ui/`).

## Deux rôles, comme dans Fact_Revenue

| Fiche | Colonne Fact_Revenue | Porte |
| --- | --- | --- |
| **Client final** (`end_customer`) | `End customer` | code court (trigramme IDF, WOR…), groupe, pays, statut (prospect / actif / inactif), client facturé principal, alias |
| **Client facturé** (`billable_customer`) | `Billable customer` | TVA et régime, délai de paiement **déclaré**, identifiant Pennylane, dénomination légale, pays, alias |
| **Ligne de facturation** (`billing_line`) | `Long code` × `Revenue sub-category` | rattachée à UN client final ; code long, code projet de base, produit, périodicité, première facturation, client facturé / TVA / délai propres (surcharges), statut |

Un client facturé peut facturer plusieurs clients finaux (Worldline facture IDFm et Worldline) ; un client final peut
avoir plusieurs clients facturés (surcharge au niveau de la ligne). Un même nom peut exister dans les deux rôles :
la fusion ne mélange jamais les rôles. Le nom Pennylane d'un client facturé (« REGIE DES TRANSPORTS DU TERRITOIRE DE
BELFORT ») est sa **dénomination légale**, reconnue comme alias de « RTTB », pas un autre client.

**Valeurs effectives d'une ligne** : la ligne, sinon son client facturé, sinon le client facturé du client final.

## Les codes sont la clé fiable

Un projet porte un code de base (`IDF-FR-XXX` : trigramme, pays, projet) et deux codes de facture : `SU` + base
(abonnement → ligne MRR) et `PS` + base (Professional Services → ligne PS). Fact_Revenue ne connaît que les codes de
facture (`SUIDF-FR-XXX`). Le code court de facturation est le premier segment (`SUIDF`), le trigramme du client
(`IDF`) est ce segment sans préfixe.

Le nom du client final est parfois mal saisi dans les factures (le client facturé écrit à sa place : « WORLDLINE
FRANCE SAS » sur les codes de IDFm). **Le code désigne le client final**, le nom écarté devient un alias.
Les codes ne commençant ni par `SU` ni par `PS` (`NA…`, `XF…`, `FA…`, `RD…`, `SA…`) sont hors périmètre et ignorés,
sauf si le classeur de référentiel les connaît.

Un trigramme fait **trois caractères** et un code de facture est le préfixe suivi du trigramme (cinq caractères
avant le premier tiret). Ainsi `PSA-FR-001` (Stellantis, trigramme PSA) est un code de **base**, dont les codes de
facture sont `SUPSA-FR-001` et `PSPSA-FR-001`.

## Règles de résolution

- **Facture d'abord.** Une facture Fact_Revenue l'emporte toujours sur la base (TVA, client facturé, périodicité,
  ancrage). La base renseigne les lignes **sans facture** (nouveaux clients). L'écran signale l'écart entre la TVA
  d'un client facturé et celle de sa dernière facture.
- **Facturation** : la base est projetée sur la structure des compléments (`core/projection.ts`) et lue par
  `resolveLineProfile`, par **code d'abord** (même si le nom du client de la ligne MRR est une orthographe inconnue),
  puis par nom ou alias. Ordre : facture → base clients → saisies historiques (`billing_completion`, lues, plus écrites)
  → MRR → défaut.
- **Première facturation** : `invoice` = observée dans les factures (information, la facture prime) ; `manual` = saisie,
  import ou MRR. Seule une date SAISIE sert d'ancre au moteur.
- **Délai de paiement** : la base ne porte que le délai DÉCLARÉ (conditions Pennylane). Le délai observé (médiane des
  paiements) reste calculé par le moteur et passe avant.
- **« Points à compléter »** écrit dans la base (client final retrouvé par son code, client facturé créé si besoin).
- **Cut-off (FAE)** : la TVA de la base ne comble que les clients sans facture (`withReferentialVat`).
- **Module MRR** : le sélecteur de nouvelle ligne et les catalogues PS proposent les clients et lignes de la base
  (code long, périodicité, TVA 0 / 20 %, première facturation → date de début), y compris sans facture.
- **Lignes à compléter** : client facturé, TVA, et pour une ligne MRR active : périodicité et première facturation.

## Construire la base (onglet « Import et construction »)

La base part du **Fact_Revenue actuel** (dernier instantané stocké ; actualiser d'abord depuis Power BI) et l'enrichit.
Chaque valeur est proposée avec un rang, le meilleur l'emporte :

| Donnée | Ordre de priorité |
| --- | --- |
| périodicité, première facturation, TVA, client facturé de ligne | saisies de « Points à compléter » → fiches de la première version modifiées à la main → versions MRR → classeur → factures |
| groupe, pays, code court, Pennylane, statut | idem ; classeur avant factures |
| lien client facturé d'une ligne ou d'un client final | compléments → première version → **factures actuelles** → versions MRR → classeur |
| nom canonique | classeur → factures → autres sources |

Propriétaire d'un code : (1) code exact du classeur, (2) trigramme unique du classeur, (3) client final le plus fréquent
dans les factures. Une valeur déjà saisie n'est **jamais écrasée** : on peut relancer pour ajouter les nouveaux
clients. « Aperçu » calcule sans écrire ; les **anomalies** (noms de clients facturés saisis en client final,
alias en conflit, codes hors périmètre, clients facturés sans identifiant Pennylane ou sans client final) sont listées.

Sources : Fact_Revenue (la base), lignes des versions MRR (clients à venir, périodicité, TVA, date de début),
compléments de facturation (`billing_completion`), première version de la base (`customer*`, seules les fiches
modifiées à la main d'après le journal d'audit sont reprises), et le classeur « référentiel clients et projets »
(`Dim_Customer`, `Dim_Customer_Full`, `Prospects`, `Dim_Billable`, `billable_customer` ; l'historique de
238 000 lignes n'est pas lu).

Ordre conseillé : actualiser Fact_Revenue → Aperçu avec le classeur et les quatre sources → Construire → traiter
l'onglet « Rapprochement » (doublons par rôle, clients du MRR sans fiche) → compléter les lignes signalées.

## Édition

Périodicité, première facturation, TVA, délai, client facturé et statut se modifient **dans le tableau**, sans
fenêtre, ligne par ligne ou en masse (sélection). Les codes, le produit et le projet se modifient dans la fenêtre
« Modifier la ligne ». Chaque fiche permet de fusionner manuellement deux clients du même rôle (l'ancien nom devient
un alias, lignes et liens suivent). Toutes les modifications sont journalisées (`audit_log`, module `clients`).

## Excel (import / export)

Classeur « à plat » (modèle téléchargeable) : une ligne par ligne de facturation avec client final, client facturé,
Pennylane, TVA… ; les en-têtes sont reconnus en français ou en anglais ; « Remplacer les valeurs déjà saisies » fait
du classeur la référence. L'export est relisible par l'import.

## Power BI

Jeux `end_customer`, `billable_customer` et `billing_line` de `/api/powerbi/data/<jeu>` (vues `*_powerbi`,
migration 0019). Voir `docs/powerbi-https.md`. Pour un accès PostgreSQL direct, accorder `SELECT` sur ces trois vues au
rôle `powerbi_reader`.

## Déploiement

Migrations `0018_base_clients_v2` (tables) et `0019_clients_v2_powerbi_views` (vues, remplacent celles de la première
version), appliquées par `scripts/migrate.mjs` au build Vercel. Purement additives pour les données : les tables de la
première version (`customer`, `customer_alias`, `customer_billing_line`) sont conservées, en lecture seule, comme source de
la construction. Elles seront supprimées avec `billing_completion` après la recette.

## Limites connues

- Retards et prédiction de délai de règlement ne lisent pas encore la base clients.
- Le module MRR ne gère que 0 % et 20 % de TVA : un autre taux n'y est pas prérempli.
- Une modification de périodicité ou de première facturation d'une ligne qui a des factures n'a d'effet sur la
  facturation prévisionnelle qu'en l'absence de facture (la facture prime).
