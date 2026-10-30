# INT04 — Adaptateur du moteur Python, sans activation

Date : 26/10/2026. Périmètre : INT04 uniquement du guide BIOS.

## 1. État exact de la livraison

L'adaptateur natif est implémenté et sa recette technique est réussie. La recette avec le moteur métier réellement approuvé reste en attente du manifeste et des pièces de validation de l'encadreur. Cette attente ne bloque pas la préparation du code ; elle bloque son exécution réelle.

- Aucun module activé : `/prediction` affiche toujours ComingSoon ; son statut reste `soon`.
- Aucune prédiction réelle générée, aucune publication, aucune migration distante.
- Aucun réentraînement, réglage, nouvelle sélection statistique ou changement des validations existantes.
- Les seules données créées pour les essais sont des fixtures explicitement synthétiques, dans les répertoires temporaires des tests. Elles ne représentent aucun client réel et ne prouvent pas la précision métier.

Le diagnostic est disponible dans [INT04_CONTROLES.json](INT04_CONTROLES.json).

## 2. Pourquoi les fichiers existants ne sont pas approuvés automatiquement

Les métadonnées ont été lues, sans désérialiser les anciens modèles :

- `analyses/Forecast_delai_reglement/data/models/production/production_bundle.json` possède encore `publication_gate.allowed=false` et décrit une sélection issue d'un autre pipeline.
- `analyses/Forecast_delai_reglement/data/t12/selector.json` sélectionne une baseline en développement, avec `publication_authorized=false`.
- Le moteur simplifié de recherche qui retourne un délai constant par méthode ne constitue pas un adaptateur individuel Cox/RSF approuvé.

Le nom « production » d'un dossier n'est pas une approbation. Aucun de ces fichiers n'a été modifié ou utilisé comme substitut silencieux. Votre décision de poursuivre l'implémentation en attendant l'encadreur est respectée ; elle n'est pas convertie en validation statistique.

## 3. Architecture livrée

Dans `analyses/Forecast_delai_reglement/serving/` :

| Fichier | Responsabilité |
|---|---|
| `contracts.py` | Contrats INT01 existants, validation des échanges |
| `bundle.py` | Conteneur natif figé et table de routage client/méthode |
| `manifest.schema.json` | Schéma strict du manifeste d'approbation et de compatibilité |
| `artifacts.py` | Chargement conditionnel, empreintes, environnement et parité de référence |
| `feature_adapter.py` | Variables natives disponibles à la clôture, un événement par groupe de scénarios |
| `predictor.py` | Appels aux estimateurs natifs, statuts explicites et duplication des sorties entre scénarios |
| `cli.py` | Frontière locale JSON stdin/stdout pour le futur worker, sans HTTP, base ou publication |

`requirements-serving-int04.lock` verrouille les versions observées dans l'environnement de recette. `requirements-serving.txt` référence ce verrou. Les dépendances de recherche du projet restent distinctes.

Les jobs/API et leur connexion au worker relèvent d'INT05. Le navigateur ne doit jamais lancer Python, fournir un chemin de modèle ou autoriser un manifeste.

## 4. Chargement contrôlé

Le futur worker fournit, depuis une configuration serveur protégée :

- `PAYMENT_PREDICTION_ENGINE_DIRECTORY` : répertoire privé contenant `manifest.json` ;
- `PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256` : empreinte approuvée, fournie indépendamment de ce répertoire.

Les exemples `.env.example` restent vides. Rien n'est activé par leur présence.

Avant la désérialisation, le chargeur vérifie :

1. Empreinte épinglée du manifeste, JSON sans clés dupliquées et schéma strict.
2. Approbation explicite avec identité, date et références de preuve ; finalité PRODUCTION distincte de SYNTHETIC_TEST_ONLY.
3. Empreintes du code natif, de l'adaptateur, des schémas INT01 et du verrou de dépendances.
4. Version exacte de Python et versions exactes des dépendances de recette.
5. Chemins internes au répertoire privé, limites de taille et empreintes du modèle et de la référence.

Ensuite : type natif, versions, date de fin d'apprentissage, variables autorisées et couverture des méthodes dans la référence sont contrôlés. Enfin, la requête de référence est exécutée et comparée aux sorties attendues. Tout écart bloque le chargement.

Les fichiers pickle sont du code exécutable de confiance : le manifeste épinglé doit provenir du processus d'approbation, pas d'un upload utilisateur. Un hash prouve l'intégrité, pas la qualité statistique ou l'identité du signataire. L'approbation organisationnelle et la protection de la configuration restent nécessaires.

## 5. Sélecteur et estimateurs supportés

Le format `opencell-native-serving/1` supporte :

- Médiane native `MedianBaselineModel`, méthode `B3_CLIENT_MEDIAN` ;
- Cox natif `CoxPHFit`, quantile P50 calculé par sa fonction de survie ;
- RSF native `RSFFit`, quantile P50 calculé par ses arbres de survie.

Le sélecteur est une table figée client → méthode, avec éventuel défaut explicitement approuvé. INT04 n'invente aucun seuil de confiance et ne sélectionne pas une méthode à partir des résultats de test. Sans route approuvée : `REVIEW`, date absente. Un modèle absent, Cox non convergé, forêt vide ou P50 non identifiable donne une indisponibilité explicite, sans remplacement automatique.

Les replis médiane catégorie/globale sont refusés sauf déclaration dans `allowedMedianFallbacks`. Lorsqu'ils sont autorisés, la sortie indique `APPROVED_FALLBACK`.

La version actuelle supporte uniquement `calibrationVersion=none`. Un sélecteur dynamique ou une calibration approuvée différente nécessite son format natif, une implémentation explicite et sa propre parité. Il ne faut pas convertir arbitrairement ces composants en table ou les supprimer pour faire accepter un artefact.

## 6. Clôture, historique et absence de fuite

- Entrée : requête INT01 validée, factures historiques consolidées et événements Forecast futurs impayés.
- La clôture est une fin de mois ; les événements à prédire sont strictement après cette clôture.
- Aucun apprentissage après la clôture de la requête n'est admis.
- Les observations historiques `datePaid` qualifiées servent exclusivement à construire les statistiques de règlements connus à la clôture. Une date historique postérieure à la clôture est refusée par le contrat ; l'amont doit reconstruire un état as-of cohérent.
- `Date paid` n'entre jamais dans la matrice des estimateurs ou dans un événement Forecast. Elle demeure une observation réelle, inconnue pour une prédiction future.
- Les montants, scénarios et dates théoriques de paiement sont également exclus des variables des modèles.
- Le builder natif calcule normalement l'historique à la veille d'une facture. L'adaptateur utilise des marqueurs de requête à C+1 pour demander exactement les statistiques à C, puis ajoute le calendrier de la vraie date prévisionnelle. Ces marqueurs ne sont ni des factures métier, ni des cibles inventées, ni des données persistées.
- Les marqueurs Forecast ne peuvent pas se compter mutuellement dans l'historique. Les doublons du contrat sont refusés ; un identifiant de facture commun à Legacy et Pennylane est bloqué comme ambigu, conformément au mapping INT02.
- L'origine `closingDate`, la fenêtre récente et le seuil de retard sont déclarés dans le manifeste. Leur cohérence avec l'entraînement réellement approuvé doit être démontrée par la référence, et non supposée.

## 7. Sorties et invariance des scénarios

Chaque événement unique est évalué une seule fois. Ses résultats sont recopiés sur tous ses scénarios, même si les montants diffèrent. L'ordre des lignes et des scénarios ne modifie pas le résultat.

La sortie reprend le contrat INT01 : `predictedDatePaymentExpected`, délai, méthode, statut, motif et nombre de paiements historiques. La date théorique source est préservée séparément. Aucune ligne n'est inventée ou perdue.

Les conventions de date des fonctions natives sont conservées, y compris leur traitement des jours fractionnaires. La comparaison de parité exige une date identique et une différence absolue de délai inférieure ou égale à 1e-9 jour.

`confidence` et `interval` restent null en l'absence de composant approuvé correspondant. La survie à un horizon n'est pas présentée comme une probabilité que la date prédite soit exacte. Toutes les réponses conservent `publicationAuthorized=false`.

## 8. Contrôles exécutés

- 30 tests INT04 : parité directe native des trois estimateurs, médiane connue à la main (10 et 20 jours → 15), vérification du chargeur épinglé, scénarios/montants/ordre, une évaluation par événement, entrées et modèles inchangés, aucun fit, historique as-of, population vide et absence d'historique.
- Cas de refus : fuite de label, paiement historique futur, doublons, conflit d'identité, ambiguïté intersources, route absente, repli non approuvé, moteur absent/non convergé, quantile non identifiable, code/environnement/empreintes/purpose/approbation incompatibles et référence de parité incorrecte.
- Suite Python complète : **295 tests réussis**.
- Régression ciblée BIOS INT01–INT03, Power BI et migrations : **201 tests réussis**, 16 fichiers.
- Typage TypeScript strict ciblé : réussi.

L'environnement local pandas 2.3.3 / NumPy 2.5.3 produit des avertissements de dépréciation sur les Timedelta, dont des appels dans le code natif préexistant. Les tests passent ; ces avertissements ne prouvent pas un écart de prédiction. Les versions sont verrouillées et une évolution de dépendance exige une nouvelle recette. Aucun avertissement n'a été transformé en donnée ou masqué par une correction statistique.

Commandes PowerShell de reproduction depuis `Forecast_delai_reglement` (adapter le chemin du venv sur un autre poste) :

```powershell
$env:PYTHONPATH = (Resolve-Path .\src).Path
$env:PYTEST_ADDOPTS = '--import-mode=importlib --basetemp=C:\Users\User1\Documents\Codex\int04-recipe'
& C:\Projet_Analyse_Survie\.venv\Scripts\python.exe -m pytest tests/test_serving_engine.py -q
& C:\Projet_Analyse_Survie\.venv\Scripts\python.exe -m pytest -q
```

Le point d'entrée futur est `python -m serving.cli` dans ce même répertoire, avec `PYTHONPATH` sur `src` et les dépendances verrouillées installées. Il lit une requête JSON sur stdin, retourne uniquement la réponse JSON sur stdout ; un refus retourne un diagnostic générique sur stderr et le code 2. Sans les deux variables d'artefact approuvé, il retourne `APPROVED_ENGINE_NOT_CONFIGURED` avant de lire la requête. Ce n'est pas un service exposé ou activé.

## 9. Éléments restant à valider

1. Fournir le moteur natif et le sélecteur réellement approuvés, leurs versions, la correspondance d'identités clients et la preuve de validation de l'encadreur. Ne pas rebaptiser un ancien modèle de démonstration.
2. Confirmer le périmètre des méthodes servies, les éventuels replis et la politique de variables as-of. Si le moteur approuvé comporte un autre sélecteur/calibrateur, compléter l'adaptation correspondante avant tout usage réel.
3. Exporter une requête et des sorties de référence issues du moteur approuvé, conservées en privé, couvrant toutes les méthodes servies et plusieurs scénarios. Exécuter la parité réelle ; elle n'a pas encore été réalisée.
4. Épingler l'empreinte du manifeste dans la configuration protégée du futur worker. Toute modification de code, schéma, environnement, identité ou modèle invalide cette approbation technique.
5. Réaliser ensuite INT05 pour l'orchestration ; conserver les autres validations métier/prospectives requises avant activation et publication.

**Décision INT04 : code et recette technique disponibles ; recette sur artefact réel approuvé en attente.** Cette livraison permet de poursuivre l'intégration technique sans présumer de la décision de l'encadreur.

