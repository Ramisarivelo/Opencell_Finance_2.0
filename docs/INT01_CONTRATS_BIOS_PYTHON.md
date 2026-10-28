# INT01 — Audit et contrat BIOS/Python

Date : 26/10/2026. Statut : contrat implémenté et testé ; module non activé.

## 1. Périmètre livré

- `src/modules/payment-prediction/contracts.ts` : schémas Zod stricts, types inférés et invariants relationnels.
- `contracts/payment-prediction/request.schema.json` et `response.schema.json` : JSON Schema exportés depuis Zod, partagés avec Python.
- `analyses/Forecast_delai_reglement/serving/contracts.py` : validation structurelle et relationnelle sans modèle ni accès aux sources.
- `contracts/payment-prediction/cases.json` : corpus SYNTHÉTIQUE réservé aux tests.
- Tests TypeScript/Python et script de régénération des schémas.
- `analyses/Forecast_delai_reglement/requirements-serving.txt` : dépendance jsonschema, sans ajouter Pydantic ni service HTTP.

Version du contrat : `payment-prediction/1.0.0`. Les schémas refusent les champs inconnus, les conversions implicites de booléens/nombres et les versions non supportées. Les objets d’entrée ne sont pas modifiés.

Les validations structurelles proviennent d’une source de vérité Zod exportée. Les invariants relationnels sont implémentés dans les deux langages et vérifiés par le même corpus ; ces invariants ne sont pas intégralement exprimables dans JSON Schema. Ne pas employer uniquement le fichier JSON Schema pour déclarer un échange complet valide.

## 2. Audit des points d’entrée scientifiques

| Élément lu | Rôle réel | Conséquence |
|---|---|---|
| src/opencell_payment/event_identity.py : compute_event_key | Clé à partir de colonnes configurées ; collisions auditées | L’identité doit être construite/vérifiée en amont, pas à partir de l’index |
| config.py : FORECAST_EVENT_KEY_COLUMNS | Billable/End customer, Short/Long code, Project, Revenue category, Invoice date, Period start/end | Le contrat conserve ces attributs ; les scénarios ne font pas partie de l’identité |
| src/opencell_payment/predict.py : predict_forecast_rows | Contrat expérimental basé sur un PredictionBundle et des délais par méthode | Ce n’est pas à lui seul un adaptateur Cox/RSF individuel validé |
| src/opencell_payment/selector.py : select_method/select_methods | Sélecteur de développement | Les seuils ne sont pas repris comme règles de production INT01 |
| opencell_integration/prediction_adapter.py | Baseline shadow calculée sur les lignes reçues | À ne pas sélectionner implicitement comme moteur approuvé |
| data/t12/selector.json | B3_CLIENT_MEDIAN, development_only, publication_authorized=false | Aucune preuve d’activation du modèle |
| data/models/production/production_bundle.json | Généré depuis analyses/, baseline et seuils hérités | Nom production insuffisant pour prouver l’adéquation au contrat Forecast actuel |
| data/models/final_engine/bundle_metadata.json | Autre jeu de variables et paramètres de recherche | Pas de choix automatique entre les bundles copiés |

INT01 ne désérialise aucun pickle, ne modifie pas les rapports de décision et n’entraîne aucun modèle. Le choix de l’artefact approuvé et sa parité numérique relèvent d’INT04. L’hypothèse du guide ne permet pas de transformer un manifeste historique en approbation réelle.

## 3. Matrice de correspondance

| Power BI / BIOS | Contrat de service | Python actuel / disposition |
|---|---|---|
| End customer / endCustomer | clientId après résolution d’identité | client_id ; un nom n’est pas automatiquement un identifiant stable |
| Billable customer / billableCustomer | billableCustomer | Billable customer, attribut d’identité |
| Short code / shortCode | shortCode | Attribut de clé événement |
| Invoice ID / invoiceId | invoiceId | Numéro réel conservé ; nullable Forecast, requis historique consolidé |
| Invoice Line ID / invoiceLineId | invoiceLineId | Provenance de ligne, pas grain d’apprentissage |
| Key | sourceKey | Provenance uniquement ; jamais adopté automatiquement comme eventId |
| Invoice date / invoiceDate | invoiceDate | Invoice date, YYYY-MM-DD |
| Period start/end / periodStartDate/periodEndDate | Idem | Préserver pour l’identité canonique |
| Source / source | Legacy ou Pennylane historique ; Forecast cible | Alias normalisés avant ce contrat ; autres sources refusées |
| Payment status / paymentStatus | Paid/Unpaid historique ; Unpaid cible | Booléens/vide non convertis par le validateur |
| Date paid / datePaid | historicalInvoices[].datePaid uniquement | Cible historique connue à l’arrêté, jamais variable Forecast |
| Due date / dueDate | dueDate nullable | Informations disponibles, pas d’invention d’échéance |
| Payment terms / paymentTerms | paymentTerms nullable | Traitement exact à fixer par le manifeste moteur |
| Project / project ; Long code / longCode | project ; longCode | Attributs conservés |
| Revenue category/sub-category | revenueCategory/revenueSubCategory | Attributs conservés, nulls explicites |
| Scenario / scenario | scenario, libellé non figé | Board Forecast/Sales Funnels ou scénarios historiques présents |
| Base Amount Ex VAT / baseAmountExVat | Chaîne décimale exacte à 2 chiffres ou null | Métadonnée scénario ; pas une feature par défaut |
| Currency / currency | Code à 3 majuscules ou null | Ne pas inventer EUR ; synthèses multi-devises séparées |
| Date payment expected source | sourceExpectedPaymentDate | Information distincte ; pas label observé |
| Predicted payment date / pred_Date_payment_expected_P50 | predictedDatePaymentExpected | Sortie prévue ; aucun remplissage de Date paid |
| Predicted payment delay days / pred_Delay_P50 | predictedDelayDays | Délai non négatif ; définition d’origine inchangée |

Le contrat Forecast BIOS actuel ne contient pas tous ces champs. INT02 doit compléter son extraction sans casser MRR. Il ne faut pas inventer les champs manquants dans le validateur INT01.

L’identité canonique doit être déterminée avant l’appel. Le contrat prêt au calcul exige eventId et clientId non vides. Les lignes impossibles à identifier doivent être conservées dans le bilan d’import/revue en INT02, sans fausse identité. Les autres attributs nullable ne certifient pas qu’un modèle donné puisse les utiliser : la compatibilité avec ses variables sera contrôlée en INT04.

## 4. Traduction des méthodes et des statuts

| Valeur historique | Valeur canonique possible | Condition |
|---|---|---|
| B3_CLIENT_MEDIAN / CLIENT_MEDIAN / mediane_client | CLIENT_MEDIAN | Même définition et preuve de sélection |
| COX_P50 | COX | Adaptateur quantile validé |
| RSF_P50 | RSF | Adaptateur quantile validé |
| Moyennes ou médianes de repli | APPROVED_FALLBACK | Règle/version/motif explicitement approuvés |
| KM_P50 | Non pris en charge dans v1 | Référence de validation, pas méthode servie implicitement |
| ESTIMATED_SHADOW / experimental_baseline | Pas de conversion automatique | Une sortie expérimentale n’est pas promue par renommage |
| ESTIMATED | ESTIMATED | Date, délai et méthode obligatoires |
| REVIEW/UNAVAILABLE/OUT_OF_SCOPE | Idem | Date/délai/méthode/confiance/intervalle nuls, motif obligatoire |

Cette matrice spécifie les correspondances à vérifier ; elle n’implémente pas l’adaptateur de production INT04.

## 5. Invariants exécutés

- Version exacte, propriétés inconnues refusées, dates calendaires ISO réelles, UUID de run et SHA-256 valides ; aucune coercition des statuts.
- Arrêté fin de mois ; historique facturé au plus tard à l’arrêté ; règlement payé connu au plus tard à l’arrêté et non antérieur à la facture.
- Historique qualifié : Paid sans date refusé ; Unpaid avec date refusé ; une facture par couple source/invoiceId. Les historiques incomplets sont à orienter en revue en amont, pas à supprimer silencieusement.
- Forecast strict, impayé et futur ; une ligne par eventId/scénario ; identité cohérente entre scénarios même si les montants diffèrent.
- Date paid, ses alias et les champs de features libres interdits dans les événements Forecast et les résultats.
- Sortie estimée complète ; abstention sans fausse prédiction ; raisons obligatoires ; confiance numérique bornée et intervalle contenant la date lorsqu’il existe.
- Dates/délais/méthodes/statuts cohérents entre scénarios ; aucune ligne inventée/perdue dans validateExchange/validate_exchange.
- Contexte de run et versions identiques ; identité et date théorique source préservées ; date prédite non antérieure à la facture et postérieure à l’arrêté.
- Aucun effet sur les sources, règles de décision ou publication. La réponse v1 impose publicationAuthorized=false ; il s’agit de l’autorisation d’écriture externe, pas d’une validation statistique.

Le contrat valide la cohérence des données déclarées, pas la vérité d’un paiement, la disponibilité historique d’un snapshot ou une signature métier. Ces preuves relèvent de l’extraction, du manifeste et du suivi prospectif. Aucun seuil de confiance, minimum d’historique ou gain n’a été créé dans INT01.

## 6. Contrôles et environnement

Résultats de la vérification INT01 :

- 47 cas partagés : mêmes décisions d’acceptation/rejet en TypeScript et Python ; entrées inchangées.
- 50 tests Vitest réussis : 47 cas + marquage synthétique + contrôle des deux JSON Schemas exportés depuis Zod.
- 47 tests Python de contrat réussis.
- Régression Python complète exécutée : 265 tests réussis ; 2404 avertissements, aucune erreur lors de cette exécution.
- Typage TypeScript strict ciblé sur les contrats, tests et exporteur : réussi.
- Biome ciblé sur ces trois fichiers TypeScript : réussi après formatage.

Le dépôt BIOS ne contient pas encore node_modules. Pour ces contrôles ciblés uniquement, les dépendances déjà installées dans le dépôt voisin Opencell_Finance ont été utilisées : Zod 4.6.7 et Vitest 5.0.4, conformes aux versions déclarées. Configuration temporaire isolée, sans ajout de lien node_modules dans BIOS et sans changement du lockfile. Ce contrôle ciblé ne constitue pas un build ni une recette complète Next.js de BIOS.

Fichiers temporaires de vérification, hors du dépôt :

- `C:\Users\User1\Documents\Codex\int01-vitest.config.mjs` : racine BIOS, alias vers les dépendances installées, seulement le test des contrats.
- `C:\Users\User1\Documents\Codex\int01-tsconfig.json` : typage strict des trois fichiers INT01, sans compiler les autres modules.

### Reproduction dans un BIOS équipé de ses dépendances

Depuis la racine BIOS, après installation normale conforme au lockfile :

```powershell
pnpm exec tsx scripts/export-payment-prediction-contracts.ts
pnpm exec vitest run src/modules/payment-prediction/contracts.test.ts
pnpm exec biome check src/modules/payment-prediction/contracts.ts src/modules/payment-prediction/contracts.test.ts scripts/export-payment-prediction-contracts.ts
```

Le test de dérive exige une régénération explicite après modification des schémas structurels. Ne pas modifier les JSON Schemas Python à la main.

Depuis Forecast_delai_reglement, dans un environnement de recette :

```powershell
python -m pip install -r requirements-serving.txt
python -m pytest -q tests/test_serving_contracts.py
```

Pour la régression complète, utiliser si nécessaire un répertoire --basetemp autorisé et dédié ; ne pas confondre une erreur d’accès au temporaire avec une erreur du moteur.

## 7. Limites et décision

**INT01 validée pour le contrat et ses contrôles ciblés.** Aucune route/API, extraction, migration, page, worker ni publication n’est activé. /prediction demeure ComingSoon et le registre demeure soon. Les rapports T11–T16 et les modèles restent inchangés.

Pour INT02 : compléter et contrôler les sources Forecast (identifiants, statut, devise, dates et attributs de clé), documenter les alias réellement observés et conserver les cas incomplets dans une revue d’import. Aucun alias paid=false ou client stable n’a été supposé dans INT01.

Pour INT04 : obtenir le vrai manifeste approuvé, sa version de variables/règles, son artefact et une référence de parité numérique. Les bundles copiés et le sélecteur development_only ne permettent pas, seuls, de déclarer un moteur publiable. Cette condition n’empêche pas de valider les schémas INT01 ; elle interdit de prétendre que le modèle lui-même a été activé ou validé par ces tests.

