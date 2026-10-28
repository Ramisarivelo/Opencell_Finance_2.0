# Architecture finale proposée — Opencell Finance

## Pipeline

```text
Power BI / Fact_Revenue
  -> extraction contrôlée + manifeste
  -> normalisation et statuts
  -> identité canonique Forecast
  -> paiement intégral / censure
  -> features point-in-time
  -> baselines + Kaplan-Meier + Cox + RSF challenger
  -> calibration / sélection / bundle
  -> Forecast futurs Unpaid + date prédite
  -> aperçu utilisateur + export Excel
```

## Règle OD-07

`Revenue sub-category` est exclue de la clé canonique Forecast. Deux lignes
identiques sur les autres attributs représentent le même événement et reçoivent
la même date prédite, quel que soit le scénario.

## Parcours applicatif

1. Choisir le mois de clôture.
2. Charger Power BI ou `Fact_Revenue.parquet`.
3. Afficher dimensions, colonnes, période, sources, statuts et anomalies.
4. Filtrer Forecast, Unpaid, futurs et identifiables.
5. Appliquer le bundle validé.
6. Conserver toutes les colonnes sources.
7. Ajouter date prédite, délai, quantiles, méthode, statut, confiance, clôture et version.
8. Afficher l’aperçu et exporter en Excel.

## État des sous-tâches

| Tâche | État |
|---|---|
| T1 audit | Artefacts présents |
| T2 identité | À recalculer après OD-07 |
| T3 cibles | À recalculer après T2 |
| T4–T9 | Artefacts présents, tests à relancer |
| T10 calibration | Code présent, exécution à vérifier |
| T11–T12 | Structure présente, métriques et bundle à valider |
| T13 Forecast | Interface préparée, adaptateur bundle à valider |
| T14 cash | Module préparé, grain/montants à valider |
| T15 suivi | Registre préparé, trois clôtures nécessaires |
| T16 gouvernance | Documentation préparée |

## Avant suppression de `info`

Copier les adaptateurs Power BI, le bundle et les tests dans les modules
principaux, supprimer les références `legacy_info/`, exécuter toute la suite de tests,
archiver les manifestes et seulement ensuite supprimer le dossier `info`.


