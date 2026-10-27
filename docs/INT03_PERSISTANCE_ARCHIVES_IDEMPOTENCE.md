# INT03 — Persistance, archives privées et idempotence

Date : 26/10/2026. Périmètre : conserver une préparation INT02 et sa traçabilité, sans prédiction, activation, API nouvelle ni publication.

## 1. Choix d’architecture

Les archives chiffrées sont conservées dans PostgreSQL, avec les métadonnées et les événements préparés. Cela réutilise le stockage durable existant et permet une transaction unique, sans dépendre d’un dossier local éphémère sur Vercel ou d’un nouveau fournisseur de stockage.

La clé AES-256 est fournie par la configuration serveur et n’est jamais conservée dans la base. Les données brutes et les rapports de revue sont compressés puis chiffrés en AES-256-GCM, avec un nonce aléatoire par archive. Les gros contenus sont fragmentés en lignes de taille bornée.

Le nom SQL du schéma public ne rend pas les tables publiquement accessibles : aucune vue Power BI, URL de téléchargement ou route publique n’a été créée. Les privilèges PUBLIC et ceux du rôle powerbi_reader sont révoqués sur les tables du module. Les utilisateurs applicatifs passent par les contrôles serveur.

Cette protection vise les archives : les métadonnées des runs et les attributs canoniques des événements restent des colonnes privées en base. Ce n’est pas un chiffrement intégral de toutes les tables. Les administrateurs de base et le serveur applicatif demeurent des composants de confiance.

## 2. Tables et migration

Migration locale versionnée : `drizzle/0010_prediction_private_archives.sql`, snapshot `drizzle/meta/0010_snapshot.json` et entrée du journal Drizzle. Aucune migration distante n’est exécutée dans INT03.

| Table | Contenu |
|---|---|
| prediction_run | Périmètre, auteur, clôture, versions, empreintes, idempotence, état PREPARED et conservation MANUAL_HOLD |
| prediction_archive | Enveloppe de chiffrement, type, version de clé et rattachement au run |
| prediction_archive_chunk | Fragments chiffrés ordonnés, jamais le JSON brut |
| prediction_snapshot | Provenance de chaque source, empreinte, nombre de lignes et archive correspondante |
| prediction_event | Une identité canonique et ses attributs par événement/run, sans date de paiement prédite |
| prediction_event_scenario | Scénarios, références et montants propres ; la date éventuellement présente est la date théorique source |
| prediction_observation | Structure réservée aux paiements observés ultérieurement ; aucune observation créée par INT03 |

Les tables n’ont aucune clé étrangère vers fact_revenue_snapshot ou fact_forecast_snapshot : le remplacement d’un snapshot partagé ne supprime donc pas les archives du module.

Unicités : périmètre/clé d’idempotence, run/type d’archive, run/type de snapshot, run/événement et run/événement/scénario. Les références composées empêchent de rattacher un snapshot à une archive d’un autre run. Les suppressions en cascade sont absentes.

Des triggers refusent UPDATE/DELETE sur les contenus gelés (archives, fragments, snapshots, entrées d’événements et observations). Les métadonnées d’identité du run sont également gelées ; son état opérationnel reste séparé pour les étapes futures. INT03 n’expose aucune transition d’état et ne lance aucun worker.

Les protections SQL proviennent de `src/lib/db/prediction-guards.ts`. Elles sont installées par la migration sur PostgreSQL et par la synchronisation du schéma local PGlite. Les tests couvrent les deux chemins. Un administrateur SQL reste capable d’altérer un schéma : ce n’est pas présenté comme une impossibilité contre le propriétaire de la base.

## 3. Archives et intégrité

Cinq archives sont enregistrées atomiquement :

1. history_raw : lignes brutes Legacy/Pennylane extraites ;
2. forecast_raw : lignes brutes Forecast ;
3. request : contrat INT01 préparé et validé ;
4. quality_report : contrôles, synthèses, cas en revue et exclusions ;
5. preparation_configuration : référentiel client fourni, provenance et configuration nécessaires à la reproduction.

L’enveloppe contient version d’algorithme, identifiant de clé, nonce, tag GCM, SHA-256 du contenu clair, SHA-256 du chiffré, taille et nombre de fragments. La clé elle-même n’y figure jamais.

L’authentification cryptographique lie le contenu au périmètre, au run et au type d’archive. Déplacer un chiffré vers un autre périmètre ou type ne permet pas de le relire. Le contrôle vérifie les fragments, l’authenticité et l’empreinte après décompression.

Les valeurs non JSON (undefined, NaN, Infinity, objets Date non normalisés) sont refusées plutôt que supprimées silencieusement. Limite technique : 256 Mio de JSON clair par archive ; tout dépassement échoue, sans stockage partiel. Fragment chiffré : 192 Kio avant encodage Base64.

Ces contrôles assurent l’intégrité du contenu conservé, pas la véracité d’une facture ni l’approbation d’un modèle. Les limites de cohérence de l’extraction INT02 sont conservées dans la provenance.

## 4. Repository et autorisations

Fichiers :

- `src/modules/payment-prediction/repository.ts` : préparation transactionnelle, consultation et relecture privée ;
- `private-archives.ts` : chiffrement, authentification et rotation des clés ;
- `repository-server.ts` : branchement paresseux à getDb, requireUser et getCurrentUser existants ;
- `src/lib/db/schema/payment-prediction.ts` : schéma du module.

Le branchement serveur obtient le périmètre depuis la configuration, l’identité et le rôle depuis la session. Ces informations ne doivent jamais provenir d’un corps HTTP. L’injection de session dans les tests sert uniquement à la recette.

Droits :

- sans session, rôle nul/révoqué : accès refusé ;
- viewer : consultation et relecture dans le périmètre autorisé, sans création de préparation ;
- editor/admin : préparation dans ce même périmètre ;
- admin ne donne pas automatiquement accès à un autre périmètre.

Les lectures par identifiant recherchent simultanément runId et scopeId. Les lectures d’archives réussies sont journalisées. Les écritures d’audit de création/réutilisation appartiennent à la transaction : un échec de leur enregistrement annule toute la préparation.

Aucune route ni action de page n’est activée. La future couche INT05 devra utiliser le branchement serveur configuré, sans accepter une identité ou un périmètre déclarés par le navigateur.

## 5. Transaction et idempotence

La préparation :

1. Vérifie la session et le rôle éditeur.
2. Copie les entrées pour ne pas dépendre de mutations concurrentes du demandeur.
3. Valide la provenance et rappelle le mapping INT02 : hashes des sources et contrat INT01 contrôlés.
4. Calcule une empreinte de préparation et une clé d’idempotence.
5. Chiffre les archives sans écrire en base.
6. Insère le run sous contrainte unique ; si la même clé existe, retrouve le run canonique sans écraser ses archives.
7. Pour un nouveau run, enregistre les cinq archives, les deux snapshots, les événements/scénarios et l’audit dans une transaction unique.

Clé d’idempotence : périmètre, dataset, contenus et clôture/versions du contrat, empreinte du référentiel client et version d’identité evt-v1. Le nonce de chiffrement, l’ordre des lignes, un nouvel identifiant de clic et l’heure d’une ré-extraction identique ne créent pas de nouvelle préparation.

Une modification de source, clôture, règles/variables/modèle ou référentiel produit une nouvelle clé. Pour une véritable nouvelle préparation, fournir un nouveau runId ; réemployer le même runId pour un autre contenu est une erreur explicite.

La réponse retourne toujours le runId canonique retenu. En cas de double clic avec deux IDs différents, le second appel doit utiliser cet identifiant retourné pour la suite ; il ne doit pas continuer avec son propre identifiant provisoire.

Les contraintes SQL traitent aussi les appels simultanés depuis plusieurs instances du repository. Aucun verrou mémoire local n’est utilisé pour garantir l’unicité.

PREPARED signifie « entrées persistées », pas « modèle validé » ou « prévisions calculées ». Les préparations vides ou entièrement en revue sont conservées avec leur diagnostic sans fabriquer d’événement ni de paiement.

## 6. Configuration et conservation

Variables ajoutées à `.env.example`, avec valeurs vides :

```text
PAYMENT_PREDICTION_SCOPE_ID=
PAYMENT_PREDICTION_ARCHIVE_ACTIVE_KEY_ID=
PAYMENT_PREDICTION_ARCHIVE_KEYS_JSON=
```

Le trousseau JSON associe un identifiant de version à une clé Base64 de 32 octets. Aucune clé utilisable n’est fournie par défaut ; aucune clé n’est générée automatiquement ou stockée dans le dépôt. Une configuration manquante ou invalide empêche la création du repository de prédiction et toute préparation. L'authentification existante peut consulter sa base de droits avant cette étape.

Pour une rotation, fournir l’ancienne et la nouvelle clé, puis sélectionner la nouvelle comme active. Les anciennes archives restent chiffrées avec leur clé initiale. Conserver les anciennes clés de façon privée pour permettre leur relecture ; leur perte rend les archives concernées illisibles. Une stratégie de sauvegarde doit conserver séparément les sauvegardes PostgreSQL et le trousseau privé. La clé n’est jamais envoyée au navigateur ni dans un export.

Politique livrée : MANUAL_HOLD, aucune suppression automatique et aucune durée arbitraire. Aucun endpoint de purge n’existe. Toute purge ultérieure exige une politique approuvée et une procédure administrative distincte, documentant les périmètres, sauvegardes et conséquences. Il ne faut pas désactiver les triggers dans le parcours applicatif pour contourner cette conservation.

Les sauvegardes de base et la conservation du trousseau sont à configurer sur l’infrastructure réelle avant utilisation. INT03 n’invente ni engagement d’hébergement ni durée de conservation validée.

## 7. Contrôles exécutés

La recette utilise PGlite : PostgreSQL embarqué en mémoire pour les tests de migration/transaction et une base temporaire sur disque pour vérifier la réouverture. Aucun DATABASE_URL distant ni migration Neon n’a été utilisé.

Contrôles couverts :

- Application de toute la chaîne de migrations sur une base vide, puis réexécution sans doublon.
- Préparation complète : cinq archives, deux snapshots, un événement et ses deux scénarios synthétiques, sans résultat de modèle.
- Deux appels identiques avec IDs de clic/heures différents : un seul run canonique.
- Appels simultanés depuis deux instances du repository : une seule création.
- Ordre des lignes différent : même identité de contenu.
- Source ou règles modifiées : nouvelle préparation, ancien contenu inchangé.
- Même runId réemployé pour un autre contenu : refus explicite.
- Session absente/révoquée, viewer en écriture et accès à un autre périmètre : refus.
- Échec volontaire de l’audit : rollback de toutes les lignes de préparation.
- Suppression/remplacement du snapshot partagé : archives conservées et relisibles.
- UPDATE/DELETE SQL d’un enregistrement gelé : refus par les triggers.
- Power BI reader : aucun droit SELECT sur les nouvelles tables.
- Références d’archives d’un autre run : refus par contrainte SQL.
- Chiffrement/déchiffrement, nonce différent, fragments manquants/altérés, mauvaise clé et mauvais périmètre/type/run : contrôlés.
- Rotation de clé et absence de configuration : contrôlées sans secret par défaut.
- Fermeture/réouverture d’une base sur disque : même requête archivée et même run relus avec un nouveau repository et un nouveau trousseau.
- Synchronisation du schéma local : mêmes protections que la migration versionnée.

Les données et clés de recette sont explicitement marquées SYNTHETIC et ne servent pas comme informations métier. Le répertoire temporaire de durabilité est supprimé après vérification de son chemin exact ; aucun dossier utilisateur préexistant n’est supprimé.

Résultats : non-régression générale de l’application exécutée avec 701 tests réussis. Une suite MRR est ignorée automatiquement, ses classeurs réels de test n’étant pas présents. Trois tests complémentaires de durabilité/parité SQL ont ensuite réussi. Le build complet Next.js et le déploiement ne sont pas déclarés validés par cette recette.

Le dépôt BIOS n’a pas encore ses bibliothèques applicatives complètes sous node_modules. Les contrôles utilisent les dépendances déjà installées dans Opencell_Finance via une configuration temporaire hors dépôt, sans modifier le lockfile. Aucun chemin vers ce dépôt voisin n’a été introduit dans le code de production.

## 8. Reproduction des contrôles

Depuis BIOS, après installation normale des dépendances conformément au lockfile :

```powershell
pnpm exec vitest run src/modules/payment-prediction src/lib/db/migration.test.ts
pnpm test
pnpm exec biome check src/modules/payment-prediction src/lib/db/schema/payment-prediction.ts src/lib/db/prediction-guards.ts src/lib/db/index.ts src/lib/db/schema/index.ts
```

Les tests n’utilisent que des bases de recette. Ne pas lancer scripts/migrate.mjs ou pnpm db:migrate contre une base distante sans autorisation de déploiement. Le build Vercel actuel applique les migrations : son lancement dans un environnement connecté nécessite donc la revue du SQL ajouté.

Pour une préparation ultérieure, côté serveur uniquement :

```typescript
const repository = await configuredPredictionRepository();
const saved = await repository.prepare({ sources, context, clients, provenance });
// Continuer avec saved.runId, même si le clic avait proposé un autre UUID.
```

Cette séquence n’est pas branchée à une page ou une route dans INT03. sources, clients et provenance doivent venir de la préparation serveur contrôlée INT02 ; les versions doivent correspondre au moteur approuvé. Elle ne produit aucune date prédite.

## 9. Limites et points à configurer avant usage réel

- La migration existe et a été testée localement ; elle n’est pas appliquée à une base distante par cette tâche.
- Configurer le périmètre serveur, les clés privées, les sauvegardes et la conservation du trousseau avant toute préparation réelle.
- Le contrat conserve une référence logique sourceSnapshotId de type content:hash. Le snapshot SQL possède un UUID technique distinct ; le lien se vérifie par run, type de source et sourceSha256. Aucun rattachement à un snapshot partagé remplaçable.
- La politique MANUAL_HOLD interdit la purge automatique ; une politique de conservation plus précise reste à approuver avant mise en exploitation.
- L’état PREPARED ne valide pas un modèle, un paiement, un rapprochement ni une clôture prospective.
- Aucun résultat de modèle n’est persisté en avance sur INT04 ; aucune observation de paiement n’est fabriquée pour remplir la table future.
- L’intégration reste ComingSoon/soon. Aucun entraînement, prédiction, publication ou activation.

INT03 est validée pour les fonctions de persistance, confidentialité applicative, intégrité et idempotence couvertes par la recette. Les étapes suivantes restent séparées.


### Bilan final ciblé

- 201 tests réussis dans 16 fichiers : contrats INT01, extraction/mapping INT02, persistance INT03, connecteurs Power BI et migrations.
- Typage TypeScript strict ciblé : réussi.
- Biome : 23 fichiers vérifiés, aucune correction restante.
- Base sur disque refermée/réouverte : archives relues à l’identique.
- Aucune migration distante, génération de prédiction ou activation.

Configurations temporaires utilisées : C:\Users\User1\Documents\Codex\int03-regression.config.mjs, int03-full-regression.config.mjs et int03-tsconfig.json. Elles résolvent seulement les dépendances installées pour la recette ; le code du module n’en dépend pas.
