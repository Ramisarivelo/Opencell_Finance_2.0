# INT05 — File persistante, worker et API sécurisées

Date : 26/10/2026. Périmètre : INT05 uniquement. Le module reste désactivé et aucune publication n'est autorisée.

## 1. Livraison et limites de validation

L'ébauche présente dans le projet a été complétée : transport stdin vers Python corrigé, précontrôle INT04, renouvellement des baux, protection contre les anciens workers, annulation coopérative, attentes persistantes entre reprises et tests des vraies fonctions de route.

Aucune extraction réelle ni prédiction réelle n'a été lancée par cette tâche. Les essais utilisent des données synthétiques et des bases locales isolées. La parité métier avec un moteur approuvé reste bloquée selon INT04 ; elle ne peut pas être validée par les réponses simulées du worker.

La page `/prediction` et le registre des modules conservent respectivement `ComingSoon` et `soon`. Les fichiers `.env` et `.env.local` réels ne sont pas modifiés. `.env.example` conserve `PAYMENT_PREDICTION_ENABLED=false`.

## 2. API livrées

| Méthode | Route | Accès minimal | Résultat |
|---|---|---|---|
| POST | `/api/prediction/runs` | editor | 202 pour une nouvelle mise en file ; 200 pour une demande identique déjà enregistrée |
| GET | `/api/prediction/runs/:runId` | viewer | État, progression, dates techniques, tentatives, prochaine reprise et code d'erreur |
| POST | `/api/prediction/runs/:runId/cancel` | editor | Annulation immédiate de l'état ; 409 pour un job terminal |

Le POST ne lance ni Power BI ni Python. Le GET ne prend aucun job et ne recalcule rien. Les résultats détaillés, filtres, revue humaine et exports relèvent d'INT07/INT08.

Sécurité appliquée :

- Session BIOS et rôles vérifiés avant accès à la base ; compte sans rôle refusé.
- `scopeId` issu uniquement de la configuration serveur ; lecture/annulation hors périmètre renvoient 404.
- Vérification stricte de l'Origin sur les POST. Aucun CORS permissif ajouté.
- Corps JSON strict `{ closingDate }`, limité à 4 096 octets même sans Content-Length ; lecture bornée à cinq secondes.
- UUID et fin de mois calendaire entre 2000 et 2100 contrôlés. Aucun modèle, chemin, rôle, périmètre ou version n'est accepté du navigateur.
- Toutes les réponses sont `private, no-store`, avec `Vary: Cookie` ; aucune donnée de source ou erreur interne n'est renvoyée.
- Erreurs stables : `{status:"BLOCKED", code:"...", publicationAuthorized:false}`.

Le module désactivé renvoie `PREDICTION_MODULE_DISABLED` pour une création. La consultation authentifiée et l'annulation d'un job existant restent possibles.

## 3. Persistance et idempotence

`prediction_job` enregistre l'identité figée, l'état, la progression, les tentatives, les baux et `available_at` pour les reprises différées. `prediction_result` conserve les sorties validées, sans colonne Date paid.

La clé de mise en file couvre le périmètre, la clôture et les versions contrat/modèle/règles/features/identité. Répéter la même demande retourne le même run, y compris après échec ou annulation : le POST ne sert pas à effacer un échec ni à fabriquer une nouvelle version. Une nouvelle campagne ou une nouvelle version doit être gouvernée explicitement.

Après préparation, les reprises relisent la requête chiffrée INT03. Elles ne remplacent pas les sources par une extraction plus récente. Les résultats ne sont écrits qu'après contrôle INT01 de la population, des versions et de l'invariance scénario, dans la transaction qui termine le job. Les sorties existantes sont immuables.

Les métadonnées et résultats sont privés dans PostgreSQL ; les sources et requêtes restent dans les archives chiffrées INT03. Les droits PUBLIC et powerbi_reader sont révoqués sur les tables de jobs et résultats. Aucun flux de publication Power BI n'est ajouté.

Migration : `drizzle/0011_prediction_jobs.sql` et instantané associé. Appliquée seulement aux bases de test. Aucune migration distante n'a été exécutée.

## 4. États, progression et baux

`QUEUED → EXTRACTING → VALIDATING → PREDICTING → CHECKING → COMPLETED`

États terminaux supplémentaires : `FAILED`, `CANCELLED`. La progression 0 à 5 représente des jalons réellement franchis/démarrés ; ce n'est pas un pourcentage du temps total estimé. Les dates UTC de début/fin et d'actualisation sont persistées.

- Prise transactionnelle avec `FOR UPDATE SKIP LOCKED` et verrou consultatif transactionnel.
- Par prudence, un seul job de prédiction actif par base. Cette politique limite aussi le cumul des appels ExecuteQueries entre workers du module ; les autres modules et applications peuvent encore provoquer un HTTP 429.
- Identifiant de bail unique à chaque tentative, même si le worker redémarre avec le même nom.
- Heartbeat au plus toutes les cinq secondes, et au plus au tiers de la durée du bail.
- Un bail expiré ne peut pas être ravivé. Un ancien worker ne peut ni terminer ni faire échouer une tentative reprise.
- Une annulation passe immédiatement le job à CANCELLED. Le processus de calcul et les requêtes réseau sont arrêtés coopérativement ; aucune sortie partielle n'est validée.
- Si un processus meurt sans nettoyage, le prochain worker reprend le job après expiration du bail, ou le termine en échec si les tentatives sont épuisées.
- Création, prise, jalons, annulation, reprise et terminaison sont audités ; les heartbeats ne surchargent pas le journal.

## 5. Délais et reprises

- Tentatives totales : deux par défaut, configurables de une à cinq.
- Attente durable exponentielle : au minimum 5 s, 10 s, 20 s, 40 s entre les tentatives concernées.
- Un Retry-After Power BI valide prolonge cette attente ; au-delà d'une journée, une revue manuelle est demandée plutôt qu'une reprise prématurée.
- Reprises pour les interruptions réseau, HTTP 429/5xx, certains problèmes d'actualisation, timeout moteur et timeout global.
- Les erreurs d'autorisation, schéma, mapping, manifeste et approbation sont terminales ; aucun repli vers une démonstration.
- Durée d'un essai : 30 minutes par défaut, configurable de 10 secondes à une heure.
- Appel au moteur : 120 secondes par défaut, configurable de une seconde à dix minutes.
- Les délais SQL/connexion doivent également être configurés sur l'hébergement PostgreSQL avant exploitation. La recette locale ne certifie pas une latence maximale du réseau ou de la base distante.

Les appels DAX sont séquentiels avec espacement de 600 ms. La présence de nouvelles données n'est jamais supposée : les contrôles de complétude INT02 et de cohérence d'actualisation restent appliqués.

## 6. Frontière Node/Python et blocage INT04

Le worker séparé utilise `execFile`, sans shell, avec stdin JSON fermé après écriture et limite d'échange de 32 Mio. Les logs du moteur et son environnement ne reçoivent ni token Power BI, ni identifiants DB, ni clé d'archive. Seuls les paramètres système nécessaires et les chemins/versionnements privés du moteur sont transmis.

Le CLI INT04 possède désormais un mode `--check` : il charge le manifeste épinglé et exécute ses contrôles de parité avant de répondre READY. Il ne lit pas de requête métier sur stdin. Le worker réalise ce précontrôle avant toute extraction du job. Sans approbation réelle, il termine avec un diagnostic explicite et n'invente aucune prédiction.

La prédiction recharge à nouveau le moteur épinglé et vérifie INT01 avant toute persistance. Une modification du code Python, dont cet ajout au CLI, implique de recalculer les empreintes du futur manifeste approuvé. Aucun manifeste réel approuvé n'a été créé ou modifié.

L'exécution Python est refusée dans Vercel/edge. Les fonctions API ne contiennent aucun appel au venv Windows.

## 7. Configuration du futur hébergement

Utiliser `.env.example` pour la liste complète, sans y placer de secrets réels. Le worker exige :

1. Le même `DATABASE_URL` PostgreSQL que le serveur BIOS. **PGlite sur disque n'est pas une base partagée entre deux processus** ; le worker refuse ce repli local.
2. Le même périmètre serveur, les clés privées d'archives, le dataset Power BI explicite et les droits de lecture nécessaires.
3. Les versions gelées, un référentiel client privé validé, le manifeste approuvé et son empreinte indépendante.
4. Un hôte de worker durable, Python et les dépendances INT04 verrouillées ; supervision, redémarrage et délais SQL adaptés.
5. Une décision ultérieure explicite d'activation. La création API et le démarrage du worker refusent le flag false ; le menu reste indépendant et désactivé dans cette tâche.

Commandes prévues après cette configuration, sans les lancer contre des données réelles aujourd'hui :

```powershell
pnpm prediction:worker --once
pnpm prediction:worker
```

Le script accepte SIGINT/SIGTERM : il cesse de prendre de nouveaux jobs après le travail en cours. L'hôte doit laisser un délai suffisant pour la terminaison, ou s'appuyer sur la reprise par bail après arrêt forcé.

## 8. Identifiants de job et requête canonique

L'API conserve un identifiant stable de mise en file dans `runId`, utilisé dans l'URL des opérations. `preparedRunId`, initialement null, désigne ensuite la requête canonique INT03 transmise au moteur. Ils sont normalement identiques ; ils peuvent différer lorsqu'une archive identique existait avant le job.

Le rattachement est vérifié dans le périmètre et les versions du job, puis figé par trigger. La requête chiffrée n'est ni réécrite ni dupliquée : son runId reste celui de l'échange INT01 et des résultats. La future consultation INT07 devra résoudre les résultats via `preparedRunId`. Ce cas est couvert par un test de reprise d'une archive préexistante.

## 9. Contrôles de recette

Les tests couvrent notamment :

- Fonctions réelles de route : 202, réutilisation 200, GET sans recalcul, 401/403/404, Origin, taille réelle du corps, délai de lecture, schéma strict, absence de secrets dans les erreurs et headers no-store.
- SQL local : migration fraîche, protection des identités/résultats, conservation de la file après fermeture/réouverture d'une base sur disque et refus d'un ancien bail.
- Worker : jalons, autorisation INT04 avant extraction, timeout global, heartbeat sur opération longue, reprise bornée/différée, Retry-After, archive préexistante, population exacte et refus des divergences scénario ou fuites de Date paid.
- Transport réel Node → processus Python local : stdin fermé, UTF-8, absence de secrets hérités, timeout, annulation et refus du vrai CLI INT04 sans manifeste approuvé. Le processus d'écho positif est une fixture synthétique explicitement distincte d'un modèle.
- Régression Python INT04 après ajout du mode --check ; typage TypeScript ciblant modules, routes et script du worker ; Biome.

Reproduction dans un environnement BIOS équipé de ses dépendances :

```powershell
pnpm exec vitest run src/modules/payment-prediction
pnpm test
pnpm exec biome check src/modules/payment-prediction src/app/api/prediction scripts/prediction-worker.ts
```

Les tests du transport cherchent `TEST_PREDICTION_PYTHON`, puis le venv voisin du projet. Leur exécution exige cet interpréteur ; les fixtures ne sont jamais des modèles publiables.

Sur ce poste, les recettes utilisent les dépendances déjà installées dans `C:\Projet_Analyse_Survie\Opencell_Finance\node_modules`, via les configurations temporaires `int03-regression.config.mjs`, `int03-full-regression.config.mjs` et `int05-tsconfig.json` dans `C:\Users\User1\Documents\Codex`. Ces chemins sont propres à la recette, pas au code de production. Aucun téléchargement de dépendances n'a été effectué.

## 10. Conditions restant avant usage réel

1. Approbation et artefact réel INT04, avec empreintes actualisées et parité réelle démontrée. Les succès synthétiques ne lèvent pas ce blocage.
2. PostgreSQL partagé, migration relue puis appliquée lors d'un déploiement autorisé ; secrets, archives privées et versions cohérentes entre app et worker.
3. Déploiement supervisé du worker séparé, puis test de concurrence/reprise sur le PostgreSQL cible. La recette locale PGlite ne certifie pas les connexions, permissions ou délais de l'hébergement distant.
4. Validation de la conservation, des accès, de la supervision et des délais SQL ; les procédures INT03 et les validations métier/prospectives restent applicables.
5. Activation explicite et travaux UI séparés. Aucune de ces actions n'est réalisée dans INT05.

Décision : INT05 est livrée pour sa recette technique locale ; le moteur et le circuit réels restent bloqués tant que ces conditions ne sont pas réunies. Aucun résultat expérimental n'est présenté comme validé métier.

### Bilan de recette exécutée

- **244 tests ciblés réussis dans 22 fichiers** sur la version finale : contrats, extraction, archives, file/API/worker, transport Python et migrations.
- **747 tests applicatifs réussis** dans la régression large ; une suite MRR ignorée car ses classeurs réels ne sont pas disponibles.
- **295 tests Python réussis**, dont la recette synthétique INT04, après ajout du précontrôle CLI.
- Typage strict ciblé modules/routes/script : réussi. Biome : 38 fichiers vérifiés, sans correction restante.

La suite large a été exécutée après le rattachement aux archives INT03. Le dernier renforcement rendant le précontrôle du moteur obligatoire a ensuite été revérifié par la recette ciblée et le typage. Les appels au moteur simulé dans les tests sont injectés explicitement et n'accordent aucune approbation métier.

Rapport exploitable : [INT05_CONTROLES.json](INT05_CONTROLES.json).
