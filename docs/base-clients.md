# Base clients (module « Clients »)

Source unique des clients, de leur TVA, de leur délai de paiement et de leurs **lignes de facturation de
référence** (MRR et PS). Elle remplace les compléments saisis dans « Points à compléter » (`billing_completion`)
et alimente la création des lignes MRR / PS, la Base de facturation, le cut-off FAE et Power BI.

Écran : `/clients` (section « Données »). Lecture pour tous, écriture pour les rôles éditeur et administrateur.
Code : `src/modules/clients/` (cœur métier pur dans `core/`, dépôt dans `server/repository.ts`).

## Modèle

| Table | Contenu |
| --- | --- |
| `customer` | Une fiche par client final (End customer) : nom, statut (prospect, actif, inactif), client facturé (lien vers une autre fiche), pays, code court, groupe, devise, TVA (ratio décimal), régime de TVA, délai de paiement, identifiant Pennylane, notes. `name_key = norm(nom)` unique. |
| `customer_alias` | Autres orthographes du client (Fact_Revenue, classeurs, Pennylane). Un alias ne désigne qu'un client. |
| `customer_billing_line` | Ligne de référence : type (mrr / ps), code projet (Long code), produit, périodicité, TVA propre à la ligne, **première facturation prévue**, délai propre, catégorie, deal status, statut (active / terminée). Unique par client, type, code projet et produit. |

Les modifications sont journalisées dans `audit_log` (module `clients`, acteur = e-mail Entra). Les versions MRR
validées ne sont **jamais réécrites** : le rapprochement entre un client MRR et sa fiche se fait à la lecture, par
nom ou alias (`norm`), sans colonne supplémentaire dans `mrr_line`.

## Règles de résolution

- **Facture d'abord.** Une facture Fact_Revenue l'emporte toujours sur la base clients (TVA, client facturé,
  périodicité, ancrage). La base clients renseigne les lignes **sans facture** (nouveaux clients) ; l'écran
  signale l'écart entre la TVA de la fiche et celle de la dernière facture.
- **Facturation** : la base clients est projetée sur la structure des compléments (`core/projection.ts`) et lue par
  `resolveLineProfile`. Ordre : facture → base clients → saisies historiques (`billing_completion`, encore lues,
  plus écrites) → MRR → défaut. Les valeurs de niveau client (TVA, client facturé, délai) complètent toutes les
  lignes du client ; la première facturation prévue sert de date d'ancrage.
- **« Points à compléter »** écrit désormais dans la base clients (fiche créée si le client est inconnu).
- **Cut-off (FAE)** : la TVA de la fiche ne comble que les clients sans facture (`withReferentialVat`).
- **Module MRR** : le sélecteur de nouvelle ligne et les catalogues PS proposent les clients et lignes de la base
  (périodicité, TVA 0 / 20 %, première facturation → date de début), y compris sans facture.
- Une TVA ou un délai absent d'un client est repris de l'entité facturée.

## Alimenter la base (onglet « Import et amorçage »)

1. **Amorçage** depuis les compléments historiques, Fact_Revenue (client facturé, TVA, délai médian, lignes par
   code projet, première facturation observée) et les lignes des versions MRR. Aperçu avant application.
   Une valeur déjà saisie n'est jamais écrasée ; on peut relancer sans risque. Une ligne connue sans produit
   (classeur de référence) adopte le produit des factures sans créer de doublon.
2. **Classeur Excel**, lu dans le navigateur. Deux formats reconnus automatiquement :
   - *à plat* : une ligne par client (et par ligne de facturation), en-têtes français ou anglais (modèle
     téléchargeable, export de la base relisible par l'import) ;
   - *référentiel clients et projets* (`Dim_Customer`, `Dim_Customer_Full`, `Prospects`, `billable_customer`) :
     clients, groupes, codes projet, clients facturés, identifiants Pennylane et délais de paiement.
   « Remplacer les valeurs déjà saisies » fait du classeur la référence ; sinon seules les cases vides sont complétées.
3. **Rapprochement** : doublons probables (noms proches) à fusionner, clients du MRR sans fiche à créer ou rattacher.

## Power BI

Jeux `customer` et `customer_billing_line` de `/api/powerbi/data/<jeu>` (vues `customer_powerbi` et
`customer_billing_line_powerbi`, migration 0017). Voir `docs/powerbi-https.md`. Pour un accès PostgreSQL direct,
accorder `SELECT` sur ces deux vues au rôle `powerbi_reader`.

## Déploiement

Migrations `0016_clients_referentiel` (tables) et `0017_clients_powerbi_views` (vues), appliquées par
`scripts/migrate.mjs` au build Vercel. Purement additives : aucune table existante n'est modifiée.
Après déploiement : ouvrir `/clients` → « Import et amorçage » → cocher les sources → « Aperçu » → « Appliquer ».

## Limites connues

- Retards et prédiction de délai de règlement ne lisent pas encore la base clients.
- `billing_completion` n'est plus écrite ; elle sera supprimée après la recette.
- Le module MRR ne gère que 0 % et 20 % de TVA : un autre taux de la fiche n'y est pas prérempli.
