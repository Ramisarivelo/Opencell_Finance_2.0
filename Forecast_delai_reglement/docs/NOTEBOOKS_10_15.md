# Notebooks 10 à 15 — bilan et reproduction

Les six notebooks demandés sont implémentés et entièrement exécutés, conformément à la spécification, au guide OpenCode et aux règles confirmées dans docs/business_rules_confirmed.md. Les données brutes et notebooks 01–09 restent inchangés, vérification par empreintes SHA256.

## Contenu

| Notebook | Fonction |
|---|---|
| 10_intervalles_calibration | Calibration et couverture des intervalles, segments et limites liées à la censure |
| 11_evaluation_comparative | Comparaisons appariées, métriques ponctuelles et de survie, incertitude par client/mois, audit temporel |
| 12_modele_final_et_arbitre | Sélection contrôlée, réentraînement, sauvegarde et rechargement du modèle |
| 13_application_forecast | Éligibilité, invariance entre scénarios, conservation de la source, export Excel |
| 14_mesure_encaissements | Contrôle du grain monétaire, diagnostic et comparaison mensuelle historique |
| 15_suivi_prospectif | Registre immuable, rapprochement des paiements réels, contrôle de publication |

Les fonctions communes sont dans src/opencell_payment/notebook_workflow.py. Les résultats sont séparés des anciens artefacts dans data/outputs/notebooks_10_15/10 à /15.

## Exécuter

Depuis la racine, avec les artefacts T1–T9 présents :

```powershell
python -m pip install -r requirements-notebooks.txt
python scripts/execute_notebooks_10_15.py
python -m pytest tests/test_notebook_workflow.py -q
```

Le script crée un kernel neuf par notebook. La clôture expérimentale est septembre 2026 ; conserver la cohérence entre la clôture d'entraînement et l'application Forecast. Utiliser ce script plutôt que les anciens scripts de finalisation.

La suite complète inclut les tests du serving et requiert ses dépendances (requirements-serving-int04.lock). Les dépendances manquantes arrow==1.4.0 et isoduration==20.11.0 ont été installées dans un répertoire isolé de test, sans modification de l'environnement global.

## Vérification et résultats

- 6 notebooks, 34 cellules de code exécutées sans erreur ; sorties sauvegardées.
- 317 tests passent, dont 22 nouveaux ; 3 388 avertissements dans la suite complète. Ces avertissements restent une dette de maintenance, sans échec de test.
- Sélection uniquement S1/S2 ; calibration 2025 séparée. La période 2026 ayant déjà été explorée, elle ne constitue pas un test vierge.
- Aucun challenger ne satisfait les critères de gain et stabilité. B3, médiane client avec replis catégorie/global, reste retenue.
- Gain apparié par rapport à B3 : KM environ +0,74 %, RSF environ -1,39 %. Les intervalles de gain incluent zéro.
- Modèle final : 2 329 observations, 2 217 événements, 112 censures ; 86 observations en quarantaine ou hors périmètre, motifs exportés.
- Forecast : 227 054 lignes et 44 colonnes sources conservées, 37 610 lignes prédites pour 478 événements canoniques. Même prédiction pour les copies de scénario.

## Limites et suites nécessaires

1. **Historique des features** : 1 100 des 1 128 lignes de développement héritées ont une date de features postérieure à l'origine d'entraînement. Les résultats Cox/RSF correspondants restent descriptifs ; ces candidats sont exclus de la sélection à la clôture. Corriger et régénérer T6–T9 avant promotion.
2. **Intervalles** : la calibration sur les paiements observés est soumise à la censure et à la dépendance temporelle. B3 ne dispose pas d'intervalle calibré ; P10/P90 et confiance restent explicitement indisponibles. Stabilité et dérive non mesurées ne sont pas inventées.
3. **RSF** : les courbes complètes ne sont pas exportées dans les artefacts hérités. Brier/IBS RSF restent indisponibles ; aucune courbe artificielle n'est reconstruite à partir de trois quantiles.
4. **Montants** : la règle du montant encaissable doit être validée métier. 3 332 des 4 830 groupes historiques facture/scénario/devise sont à vérifier. Les sommes sont diagnostiques, sans mélange de scénarios ou devises ni double comptage des répétitions.
5. **Prospectif** : aucune clôture authentiquement prospective ni observation rapprochée n'est disponible. Les registres de rejeu historique ne sont pas considérés comme preuve prospective.

## Suivi et publication

Le notebook 15 crée des registres horodatés et contrôlés par empreinte. Les prévisions précédentes ne sont pas écrasées. Le fichier 15/observations_template.csv décrit le schéma attendu. Renseigner 15/observations.csv avec les règlements réels disponibles puis réexécuter. Les identifiants doivent être confirmés et les dates cohérentes avec le gel des prévisions ; les rejets restent visibles.

La publication reste désactivée (publication_authorized=false). Trois clôtures prospectives authentiques et les validations métier/statistique du protocole sont notamment nécessaires. Le bundle expérimental n'est pas branché au serving de production, qui conserve ses contrôles de version et d'empreinte.

## Livrables

Dans data/outputs/notebooks_10_15/ :
- 10/ et 11/ : tableaux de calibration, comparaison, gains, segments, audit temporel et graphiques.
- 12/model_bundle.pkl, manifest.json et model_card.md : estimateur et configuration.
- 13/forecast_experimental.xlsx : prédictions, données conservées et synthèse.
- 14/ : audit monétaire et encaissements diagnostiques.
- 15/ : registres, rapprochements et contrôles de publication.
- execution_report.json et validation_report.json : preuves techniques.
