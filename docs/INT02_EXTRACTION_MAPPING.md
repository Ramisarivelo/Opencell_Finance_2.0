# INT02 — Extraction Power BI dédiée et mapping INT01

Date : 26/10/2026. Périmètre : extraction et préparation seulement, sans modèle, prédiction, route nouvelle, migration ni activation.

## 1. Fichiers livrés

| Fichier | Responsabilité |
|---|---|
| src/modules/payment-prediction/source-extraction.ts | Requêtes DAX dédiées, comptage indépendant, partitions disjointes, contrôle de taille et hashes |
| powerbi-source.ts dans ce dossier | Client serveur réutilisant l’authentification Power BI existante ; contrôle HTTP/JSON, cadence et historique de refresh |
| source-mapper.ts | Normalisation, consolidation et revue ; sortie validée par PredictionRequestSchema INT01 |
| source-summary.ts | Comptages, nulls, plages de dates et sommes brutes séparées par source/scénario/devise |
| errors.ts | Erreurs explicites avec cause et solution |
| scripts/diagnose-payment-prediction.ts | Diagnostic CLI en lecture seule, sans affichage des factures/clients ou secrets |
| *.test.ts et source-test-fixtures.ts du module | Tests exclusivement synthétiques, sans usage comme données métier |

Les connecteurs partagés fact-revenue.ts/fact-forecast.ts, la page /prediction, le registre de navigation et les schémas INT01 ne sont pas remplacés. Aucun appel direct Pennylane.

## 2. Périmètres extraits

Historique brut : Source normalisée Legacy ou Pennylane. Forecast brut : Source normalisée exactement Forecast. Accrual et les autres sources ne sont pas assimilées à Forecast.

L’extraction conserve toutes les lignes de ces deux périmètres, y compris statuts inconnus et factures payées. Le classement éligible/revue/hors périmètre intervient ensuite dans le mapping : ne pas filtrer silencieusement les anomalies avant de les compter.

Projection de 24 colonnes nécessaires : Invoice ID, Invoice Line ID, Key, End customer, Billable customer, Invoice date, Date paid, Due date, Payment status, Payment terms, Period start/end date, Project, Long/Short code, Revenue category/sub-category, Scenario, Source, TransType, Period, Currency, Base Amount Ex VAT et Date payment expected.

Une valeur vide reste vide. Une colonne absente dans le modèle est une erreur de schéma DAX : ne pas inventer sa valeur ni annoncer une extraction complète. Le périmètre concerne ces colonnes nécessaires, pas une copie de toutes les colonnes du modèle sémantique.

## 3. Complétude et limites

Limites officielles Execute Queries : 100 000 lignes, 1 000 000 valeurs et 15 Mo par requête ; 120 requêtes/minute/utilisateur. Référence : [Microsoft Learn — Execute Queries in Group](https://learn.microsoft.com/en-us/rest/api/power-bi/datasets/execute-queries-in-group).

L’extracteur utilise des marges techniques : moins de 20 000 lignes, 800 000 valeurs et 12 000 000 octets par lot. La cadence minimale est 600 ms entre requêtes de données du runner. Ce contrôle n’est pas un quota partagé entre jobs : la coordination globale relève d’INT05.

Algorithme :

1. Compter les lignes du périmètre par requête scalaire indépendante. COALESCE traite le résultat BLANK d’une table vide comme un compte exact de zéro.
2. Extraire les lots suffisamment petits. Comparer leur effectif au compte attendu et contrôler la taille sérialisée.
3. Si le lot est trop gros ou tronqué, subdiviser par préfixes des colonnes Key, Invoice ID, Invoice Line ID, Long code, Scenario, Period et Invoice date. Les filtres sont disjoints ; les valeurs vides sont explicites.
4. Vérifier que les sous-comptes et lignes reçues totalisent exactement le compte parent. Aucune pagination TOPN instable et aucune suppression pour contourner les limites.
5. Recompter après chaque périmètre, puis les deux racines après extraction complète.
6. Comparer l’état du dernier refresh avant/après le lot. Refresh en cours, état inaccessible ou changement : échec du lot, pas de succès partiel.
7. Hacher le contenu brut de chaque périmètre indépendamment de l’ordre des lignes et clés JSON. Vérifier à nouveau ces hashes avant le mapping.

Erreurs HTTP 401/403/429, réponse JSON invalide et erreurs incluses dans HTTP 200 sont distinguées des erreurs de taille. Une erreur d’autorisation n’entraîne pas un faux mécanisme de pagination. Un lot indécoupable échoue explicitement.

Budgets de sécurité : 20 000 requêtes et 2 000 000 lignes brutes cumulées par lot ; leur dépassement annule l’extraction sans en tronquer le contenu. Ces limites techniques configurables ne sont pas des seuils de fiabilité métier.

**Limite de cohérence :** comptages et historique de refresh ne sont pas une transaction Power BI. Des modifications DirectQuery ou des changements à effectif constant ne peuvent pas être formellement exclus par cette seule interface. Le résultat porte donc `COUNTS_AND_REFRESH_HISTORY_ONLY`. Le gel durable et la provenance sont à archiver en INT03 ; ce code ne certifie pas une clôture prospective.

## 4. Mapping et identités

### Client

Le mapping reçoit un ClientDirectory explicite : nom exact normalisé NFC/espaces extérieurs -> identifiant client vérifié. Pas de noms clients codés dans le moteur, pas de rapprochement approximatif, ni d’identifiant créé à partir d’un numéro de ligne. Un client non résolu est conservé en revue. Les alias de clients doivent être validés dans ce référentiel ; le code ne les déduit pas.

### Historique

- Seulement les transactions explicitement Invoice. Avoirs et paiements ne deviennent pas des factures historiques ; nature inconnue en revue.
- Factures futures hors périmètre de l’arrêté.
- Paid exige une date réelle connue à l’arrêté et non antérieure à la facture. Un paiement après clôture ne sert pas à reconstruire un statut Unpaid inventé : cas en revue.
- Une facture consolidée par Source/Invoice ID, indépendamment des périodes. Références de ligne devenues multiples sont nulles dans l’agrégat ; provenance conservée dans le brut.
- Conflits d’attributs/dates : toute la facture en revue. Si une ligne est invalide, ne pas apprendre avec les autres lignes d’une facture partiellement qualifiée.
- Même numéro de facture présent dans les deux sources : revue conservatrice, sans double comptage automatique.

### Forecast

- Source Forecast, statut Unpaid et date de facture strictement postérieure à l’arrêté.
- Statuts vides/booléens non documentés : revue. Paid et dates antérieures/égales à l’arrêté : hors population à prédire.
- Une Date paid non vide sur le Forecast est un conflit à examiner ; elle n’est pas transmise à la sortie INT01.
- Identité commune : billableCustomer, clientId vérifié, shortCode, longCode, project, revenueCategory, invoiceDate, periodStartDate et periodEndDate. Aucun scénario ni montant dans cette clé.
- Identifiant technique `evt-v1:` + SHA-256 du tuple JSON : pas de concaténation ambiguë par séparateur. Il s’agit d’une identité de transport versionnée, pas d’une déclaration d’équivalence binaire avec les anciens IDs Python de recherche. L’adaptateur INT04 doit traduire/valider cette correspondance.
- Identité manquante, attributs divergents ou conflit de ligne : revue. Une anomalie identifiable sur un événement empêche d’en transmettre une version partiellement qualifiée.
- Une ligne canonique par événement/scénario ; répétitions par période dédupliquées ; montants de lignes identifiées distinctes additionnés en Decimal. Prix discordants pour une même ligne : revue, pas moyenne arbitraire.
- Devise et montant absents restent null. Pas de devise EUR, montant nul, échéance ou délai inventé. Les précisions monétaires non conformes passent en revue.

La sortie est une **requête d’entrée** validée par INT01, jamais une réponse de prédiction. Le code ne charge aucun bundle et n’appelle aucun estimateur.

## 5. Traçabilité et revue

Le résultat contient request, reviews, excluded, summaries et controls. Chaque anomalie garde ses lignes brutes et son code ; les répétitions consolidées sont comptées séparément.

Invariant obligatoire :

```text
lignes reçues = factures historiques canoniques + lignes événement/scénario
             + répétitions consolidées + lignes en revue + lignes hors périmètre
```

Les sommes du diagnostic sont marquées `RAW_PERIOD_ROWS_NOT_CASH`. Elles ne sont ni du cash attendu ni des totaux de factures consolidées. Scénarios et devises restent séparés ; valeurs invalides/manquantes comptées.

Principaux codes et actions :

| Code | Action |
|---|---|
| CLIENT_UNRESOLVED | Vérifier le référentiel client, sans inventer d’identité |
| STATUS_UNKNOWN | Documenter la valeur réelle et son sens avant ajout d’un alias |
| COLUMNS_MISSING / DAX_ERROR | Vérifier le schéma du dataset et la projection |
| PAID_DATE_MISSING | Corriger/confirmer la donnée historique, sinon garder en revue |
| HISTORY_PAYMENT_NOT_QUALIFIED_ASOF | Respecter l’information connue à l’arrêté, sans reconstruire un paiement fictif |
| HISTORY_INVOICE_CONFLICT | Examiner toutes les lignes de la facture |
| FORECAST_IDENTITY_INCOMPLETE | Compléter une donnée source vérifiée ou conserver le cas en revue |
| EVENT_ATTRIBUTE_CONFLICT / FORECAST_LINE_CONFLICT | Examiner l’événement et ses scénarios ; pas de fusion approximative |
| SOURCE_CHANGED / REFRESH_CHANGED | Relancer le lot complet sur un modèle stable |
| UNSPLITTABLE_SCOPE | Fournir une dimension discriminante fiable ou revoir le mode d’extraction |

Les messages destinés à l’UI seront traduits lors d’INT06. Les rapports et lignes de revue restent privés.

## 6. Contrôles exécutés et résultat réel

### Extraction du tenant

Rapport : `docs/INT02_EXTRACTION_LIVE.json`, généré par le diagnostic réel en lecture seule.

- Dataset : `8fe0a415-8ab8-4ab8-b87c-edcad3c9c958`.
- Début UTC : 2026-10-26T08:51:04.982Z ; fin UTC : 2026-10-26T08:56:01.836Z.
- 172 requêtes DAX de contrôle/extraction.
- Historique Legacy/Pennylane : 186 152 lignes attendues et reçues.
- Forecast : 40 560 lignes attendues et reçues.
- Total des deux périmètres sélectionnés : 226 712 lignes brutes, et non 226 712 factures distinctes.
- Scénarios observés : Board - Forecast et Sales - Funnel. Le code n’exige pas de troisième scénario.
- Forecast : dates de facture du 01/10/2026 au 15/12/2027 ; 40 560 Date paid absentes, comme attendu pour du prévisionnel ; Due date et Payment terms également vides sur ces lignes.
- Historique brut : dates de facture jusqu’au 31/01/2027 ; le mapping exclut les factures postérieures à l’arrêté demandé. Dernier paiement renseigné au 18/09/2026. Date paid minimale brute : 28/09/2001 ; toute date antérieure à sa propre facture est mise en revue lors du mapping.
- 120 430 lignes historiques sans Due date/Payment terms ; ces vides ne sont pas remplis artificiellement.
- Aucune donnée client ou facture détaillée affichée dans le diagnostic ; aucun secret copié dans BIOS. La configuration existante a été lue depuis l’ancien projet avec --env.
- Aucun calcul de prédiction, aucune publication ni écriture des sources.

L’extraction API réelle est donc vérifiée sur ces deux périmètres au moment du contrôle. Ce constat ne signifie pas que toutes les lignes sont admissibles à l’apprentissage ou à la prédiction. Le rattachement réel des clients exige le référentiel ClientDirectory vérifié ; aucun référentiel de clients fictif n’a été construit pendant INT02.

### Tests

La recette ciblée couvre les nouveaux schémas/mappings et les tests Power BI existants : projection, séparation des sources, champs vides, montants exacts, répétitions, conflits, subdivision, limites en lignes/valeurs/octets, troncature silencieuse, erreurs HTTP-200, changements d’effectifs/refresh et absence d’écriture externe.

Les cas de test sont identifiés comme synthétiques. Ils ne servent pas à produire des métriques de modèle ou des prévisions métier. Le test bout en bout s’arrête à une requête INT01 validée ; aucun estimateur n’est appelé.

Le dépôt BIOS ne dispose pas encore de ses bibliothèques applicatives complètes sous node_modules (répertoires de caches seulement). Les contrôles ciblés utilisent les dépendances déjà installées dans Opencell_Finance, via des configurations temporaires, sans modifier le lockfile ni créer une dépendance runtime sur ce dépôt voisin. Ce n’est pas un build complet BIOS.

## 7. Reproduction

Depuis la racine BIOS, après installation normale de ses dépendances conformément au lockfile :

```powershell
pnpm exec vitest run src/modules/payment-prediction src/lib/integrations/powerbi
pnpm exec biome check src/modules/payment-prediction scripts/diagnose-payment-prediction.ts
```

Diagnostic sans extraction, avec les variables BIOS si elles sont configurées :

```powershell
pnpm exec tsx --conditions react-server scripts/diagnose-payment-prediction.ts
```

Extraction réelle en lecture seule avec configuration existante explicite, sans recopier de secrets :

```powershell
pnpm exec tsx --conditions react-server scripts/diagnose-payment-prediction.ts --env "C:\Projet_Analyse_Survie\projet_opencell\.env" --live --report docs/INT02_EXTRACTION_LIVE.json
```

Le script --report écrit seulement un diagnostic agrégé/hashes. Il ne sauvegarde pas les lignes brutes et ne lance pas le mapping métier sans référentiel vérifié. Si la configuration manque : BLOCKED_CONFIGURATION, code retour 2. Si le service échoue : FAILED_NO_PARTIAL_SUCCESS, code 1. Aucun échec n’est converti en résultat vide réussi.

Les archives privées durables, migrations et signatures de snapshots seront traitées en INT03. Le worker et l’adaptateur approuvé relèvent d’INT04–INT05.

## 8. Décision et limites restantes

INT02 livre l’extraction et le mapping ; sa vérification API réelle a réussi pour les périmètres décrits. Les tests de contrat et de non-régression sont exécutés séparément de cette extraction.

Restent à fournir/vérifier pour une cohorte réelle prête au modèle : référentiel d’identités clients, règles de revue des champs manquants/conflits, compatibilité des variables du modèle approuvé et correspondance de l’identité evt-v1 avec la frontière Python. Ces points ne justifient aucune invention de données.

Le gel durable n’est pas livré en avance sur INT03. La constance des comptes et du refresh ne prouve pas une transaction sur toutes les sources DirectQuery. Les totaux bruts ne sont pas des totaux de factures ou d’encaissement.

La page /prediction et le registre demeurent ComingSoon/soon. Aucun modèle chargé, aucune prédiction générée et aucune activation ou publication.

### Résultat final des contrôles ciblés

- Vitest : 171 tests réussis, 11 fichiers (50 tests INT01, 51 tests INT02, 70 tests Power BI existants).
- TypeScript strict ciblé : réussi sur les fichiers INT01/INT02 et leurs imports.
- Biome : 13 fichiers vérifiés, aucune correction restante.
- Extraction réelle : EXTRACTED_READ_ONLY ; effectifs attendus/reçus égaux pour les deux périmètres.

Configurations temporaires de recette hors dépôt : C:\Users\User1\Documents\Codex\int02-regression.config.mjs et int02-tsconfig.json. Le build complet Next.js et le déploiement ne sont pas déclarés validés par ces contrôles.
