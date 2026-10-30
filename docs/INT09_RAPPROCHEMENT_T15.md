# INT09 — Rapprochement prospectif T15

Date : 26/10/2026. Périmètre : INT09 uniquement dans Opencell_Finance_BIOS.

## 1. Décision et portée de la validation

Le suivi T15 est implémenté : registre immuable, rapprochement sur un historique Power BI ultérieur archivé, observations séparées, métriques conditionnelles, contrôles de maturité et attestations humaines. Les contrôles locaux valident le code, pas trois clôtures métier réelles.

**Aucune extraction réelle, prédiction réelle, clôture réelle, observation métier ou attestation de l'encadreur n'a été créée pendant cette tâche. Aucune activation, migration distante ou publication.** Les données synthétiques et les dates simulées sont exclusivement des fixtures de test ou du banc navigateur isolé.

Les indicateurs `publicationAuthorized` et `reliabilityValidated` restent toujours false. Même trois rapports compatibles, matures et attestés donnent uniquement `threeConsecutiveClosuresReady` pour une revue de gouvernance. Ils ne lèvent ni INT04 ni INT05 et ne constituent pas une validation statistique automatique.

## 2. Sources et constats réels consultés

Références lues : guide d'intégration, `analyses/Forecast_delai_reglement/docs/T15_PROTOCOL_CLOTURES_PROSPECTIVES.md`, `docs/prospective_monitoring.md`, scripts de préparation/validation et plans/rapports T15 copiés.

Le rapport copié `data/t15/prospective_protocol_report.json` mentionne zéro registre trouvé et un statut BLOCKED. Le plan du 31/10/2026 indique BLOCKED_BEFORE_CUTOFF, préparé le 26/10/2026. Les replays juillet/août/septembre décrits dans les documents ne sont pas des preuves prospectives.

Ces fichiers ont été lus sans les modifier ni transformer leurs conclusions en validations. La date courante est antérieure au 31/10/2026 : l'implémentation ne contourne pas cette limite.

## 3. Contrat de rapprochement

### Registre initial

Le service utilise un job terminé, son run canonique, les résultats INT07 contrôlés et la requête INT01 archivée. Il conserve les lignes par événement/scénario avec les identifiants, l'arrêté, les dates estimées, la méthode, les versions et les références/hashes des snapshots.

L'empreinte du rapport lie ce contenu aux versions et à l'arrêté. La référence `prediction_code_version` est le SHA-256 du manifeste moteur épinglé lorsqu'il existe ; aucune version de code n'est inventée à partir d'une date ou du nom d'un client.

Un registre PROSPECTIVE_CANDIDATE exige des preuves cohérentes de gel **le jour de clôture en UTC** : sources extraites et enregistrées ce jour-là, run créé et job terminé ce jour-là, temps non futurs et référence au manifeste renseignée. Un gel tardif, un snapshot d'un autre jour ou une preuve de code absente reste **REPLAY**. Le mode ne peut plus être changé après enregistrement. Un arrêté futur est refusé.

Ce choix UTC est conservateur. Le fuseau métier et une éventuelle fenêtre de gel différente doivent être approuvés et versionnés avant un changement de règle ; aucune tolérance de retard n'est présumée.

Le registre n'effectue aucun nouveau calcul. Répéter sa création ne remplace pas l'archive existante. Une approbation de protocole ou de moteur reçue ultérieurement ne transforme pas rétroactivement un replay en preuve prospective.

### Observation ultérieure

L'entrée HTTP fournit uniquement un identifiant de job contenant une requête canonique archivée ultérieure et, éventuellement, des liens explicites vers des factures de cet historique. **Aucune date de paiement ne peut être saisie par HTTP.**

L'historique provient de `loadArchivedRequest` et de son snapshot historique INT03. Le contrôle vérifie le périmètre, les archives, les empreintes et la chronologie : arrêté d'observation après le registre, extraction et enregistrement du snapshot postérieurs au gel, aucun arrêté ou timestamp futur. Le run original ne peut pas servir d'observation de lui-même.

L'état terminé du modèle du job d'observation n'est pas nécessaire : c'est sa requête préparée et son historique archivé qui constituent la source. Aucun moteur n'est appelé pour observer un paiement. Un identifiant d'extraction brute ou un chemin de fichier local n'est pas accepté à la place de ce contrat.

Les sources externes portant les noms Legacy et Pennylane sont les valeurs de Source de Fact_Revenue dans les archives Power BI. **INT09 n'appelle pas l'API Pennylane.** Le rapprochement Forecast→Invoice est optionnel : la prédiction et son apprentissage utilisent l'historique réel Invoice ; une prévision conserve Date paid=null.

### Identification des factures

- Rapprochement automatique en deux niveaux, avec un client canonique identique et une seule facture/source possible :
  1. référence `Invoice ID` exacte lorsqu'elle existe déjà ;
  2. traduction Forecast→Invoice par `(clientId, sourceKey)` lorsque le Forecast n'a pas encore d'Invoice ID. Le Forecast porte `TransType=Forecast` et sa clé stable (`Key` normalisée en `sourceKey`) ; lors de la facturation, la ligne historique porte `TransType=Invoice`, un nouvel `Invoice ID` et la même clé stable. Cette seconde correspondance accepte une date de facture réelle postérieure ou égale à la date Forecast, mais refuse une date antérieure.
- Plusieurs scénarios d'un événement ne créent qu'une observation. Leurs références peuvent différer ; si elles conduisent à plusieurs factures réelles, le cas reste ambigu.
- À défaut, l'API peut recevoir une association motivée `eventId + source + invoiceId`. La facture doit réellement exister dans l'historique archivé et le client doit correspondre. Le lien est conservé dans la preuve privée ; il n'autorise aucune saisie de paiement.
- La même facture réelle affectée à plusieurs événements du même rapprochement place ces événements en revue. Aucun doublage des métriques.
- Aucun lien par montant seul, similitude de nom ou date estimée.

L'interface courante lance les liens automatiques. Les liens manuels motivés relèvent de l'API structurée ; aucun formulaire permettant de fabriquer une date réelle n'est ajouté.

### États distingués

| État | Interprétation |
|---|---|
| FORECAST_NOT_OBSERVED | Aucune facture réelle identifiée. Ce n'est ni un impayé réel ni une preuve d'annulation. |
| MATCH_REVIEW | Plusieurs références/sources possibles, client différent, lien inexistant ou facture affectée à plusieurs événements. |
| FORECAST_MODIFIED | Date de facture ou attributs de projet/période différents du Forecast gelé. Exclu des métriques automatiques. |
| MATCHED_OPEN | Facture réelle identifiée et encore Unpaid dans le snapshot. Censure documentée depuis la date de facture réelle. |
| MATCHED_PAID | Facture réelle identifiée avec une date réelle de règlement issue de l'archive. |
| PAYMENT_BEFORE_FREEZE | Facture ou paiement déjà connu avant le gel : exclu de la preuve prospective. |

Les données canoniques actuelles ne fournissent pas de preuve structurée suffisante pour déclarer automatiquement une annulation, un remplacement ou un éclatement. Ces cas restent non observés/modifiés/en revue ; il faudra une preuve source ou une décision métier spécifique, sans inventer leur réalisation.

`Date paid` reste une observation réelle future, inconnue lors de la prédiction. Pour une conversion Forecast→Invoice, elle est lue exclusivement sur la ligne `TransType=Invoice` archivée ; elle n'est jamais copiée depuis la prévision ni déduite de la date attendue. INT09 l'enregistre uniquement dans `prediction_observation.observed_paid_date`, avec ses preuves. Il ne modifie ni Fact_Revenue, ni la date attendue source, ni les prédictions initiales, ni les variables du moteur.

L'interprétation Paid/datePaid reprend le contrat historique qualifié déjà validé (règlement intégral). L'application ne reconstitue ni paiements partiels ni distinction paiement/avoir si ces éléments ne sont pas exposés dans ce contrat ; tout changement de cette sémantique impose une nouvelle qualification de la source.

## 4. Maturité et métriques

Le protocole est un objet privé versionné et épinglé, **sans valeur métier par défaut inventée**. `T15ProtocolSchema` demande :

| Champ | Règle |
|---|---|
| version, approvalReference | Version et référence réelle de l'approbation fournie par l'organisation. |
| requiredClosures | Exactement 3. |
| maturityDays | Au moins 120 jours, conformément au protocole conservé. |
| horizonsDays | Horizons explicites, croissants et uniques. |
| minObservedPayments, minObservedClients | Supports minimaux explicites, à fournir après approbation. |
| minPredictionCoverage | Seuil explicite, au moins 50 %, sans remplacer le support observé. |
| minMatureFraction | Fraction minimale d'événements effectivement matures. |
| maxReviewFraction | Fraction maximale des cas matures non résolus. |
| maxMaeDays, maxAbsoluteBiasDays | Seuils métier approuvés ; s'ils sont absents/null, le rapport reste bloqué. |

La configuration serveur est :

```text
PAYMENT_PREDICTION_T15_PROTOCOL_JSON=
PAYMENT_PREDICTION_T15_PROTOCOL_SHA256=
```

Les valeurs restent vides dans `.env.example`. Le SHA-256 porte sur le JSON canonique (`canonicalJson`) du protocole validé par le schéma. Les valeurs ne viennent jamais du navigateur. La vérification d'un hash n'est pas, à elle seule, une signature de l'encadreur : le provisionnement doit s'appuyer sur une approbation externe réelle.

La maturité est évaluée depuis **la date de facture prévisionnelle de chaque événement**, pas uniquement depuis la clôture. Par horizon H, il faut atteindre `max(maturityDays, H)` jours après cet événement. Un Forecast fin 2027 ne devient pas mature 120 jours après octobre 2026.

Les métriques de date sont calculées sur les événements estimés, matures et rapprochés à des paiements qualifiés uniquement :

- erreur signée = date estimée gelée − date réelle observée ; un biais négatif indique une estimation trop précoce ;
- MAE = moyenne des erreurs absolues sur cette même population ;
- effectif de paiements et clients distincts ;
- couverture d'intervalle uniquement lorsque l'intervalle existe ; une absence reste null ;
- compteurs de censures réelles, Forecast non observés et cas en revue par horizon.

Les paiements après H sont censurés à cet horizon ; une facture réellement ouverte reste censurée sans imputation. Un Forecast non réalisé n'est jamais transformé en censure d'une facture réelle. Des effectifs insuffisants produisent null et des blocages, pas zéro jour d'erreur.

Cette MAE conditionnelle sur les paiements observés ne démontre pas à elle seule la performance sur les impayés ou tout le portefeuille. Aucun C-index, score IPCW, recalibrage, comparaison à une baseline absente ou gain nouveau n'est fabriqué. `baselineComparison` reste null : un comparateur figé sur la même population serait nécessaire pour une conclusion comparative.

Un historique d'observation contenant des cas en quarantaine reste signalé et bloquant pour l'attestation. Il faut qualifier cette source ou une cohorte explicitement approuvée ; on ne suppose pas que les valeurs manquantes sont remplies.

## 5. Attestations et décision sur les trois clôtures

Une attestation porte sur l'empreinte exacte du **rapport de rapprochement** :

1. Administrateur : attestation TECHNICAL motivée.
2. Éditeur/administrateur distinct : attestation BUSINESS motivée, après revue INT08 APPROVED du rapport initial.

L'auteur vient de la session, l'horodatage du serveur/base. Aucun nom de signataire, rôle ou timestamp signé n'est accepté du corps HTTP. Il s'agit d'attestations applicatives auditables, pas de signatures électroniques certifiées créées pour l'encadreur.

Un replay, un rapport non mature, une source en revue ou un seuil non satisfait ne peut pas être attesté. Une empreinte ou un batch périmé est refusé. Les attestations sont append-only, idempotentes pour une même requête et ne permettent jamais la publication.

Une extraction ultérieure produit un nouveau rapport et exige de nouvelles attestations. Les anciennes preuves restent conservées. Si la revue INT08 est ensuite rejetée, la clôture cesse de compter, sans effacement des signatures historiques.

Pour le pilote, le bilan n'exige aucune clôture prospective. Trois **mois distincts et consécutifs** restent une exigence optionnelle de validation de fiabilité et de publication, avec leur rapprochement mature et leurs attestations. Plusieurs runs du même mois ne font pas trois clôtures. Le statut READY concerne uniquement une **revue de gouvernance** ; `reliabilityValidated` et `publicationAuthorized` restent false et INT10 n'est pas exécutée.

## 6. Persistance, idempotence et sécurité

- `prediction_t15_register` : un registre immuable par run canonique, protocole, empreinte, mode et preuve privée.
- `prediction_t15_batch` : rapprochements successifs avec arrêté d'observation, source, empreinte et synthèse.
- `prediction_observation` : une observation par événement/batch, détails et archive de preuve, séparée des résultats prédictifs.
- `prediction_t15_signature` : attestations liées au batch et à son empreinte.
- `prediction_archive`/chunks : registres et rapports chiffrés AES-256-GCM, mécanisme INT03 existant.
- `audit_log` : gel, rapprochement, réutilisation de contenu et attestations, dans la même transaction que les données.

Les mutations sont sérialisées par verrou du run canonique. Un même rapport ne crée pas de doublon même avec une nouvelle clé de requête ; une clé réutilisée avec un contenu différent est refusée, y compris après réutilisation d'un rapport existant. Aucun batch plus ancien que le dernier arrêté observé ne remplace la vue courante.

La révision de base de données ordonne les rapprochements d'un même arrêté même si leurs timestamps sont égaux. Elle ne fabrique ni date métier ni horodatage. Une lecture en transaction repeatable read maintient une vue cohérente des observations, synthèses et signatures.

Les migrations INT09 sont `0013_prediction_t15_monitoring.sql` et `0014_prediction_t15_revision.sql`, avec snapshots/journal Drizzle. Elles sont testées localement uniquement. Les gardes d'immutabilité sont partagés entre migrations et `pushLocalSchema`, y compris pour la revue INT08 dont la protection locale a été harmonisée.

## 7. API et interface

| Route | Droit et usage |
|---|---|
| GET .../monitoring?page=1&pageSize=50 | Viewer, périmètre serveur ; observations paginées 25/50/100. |
| POST .../monitoring/register | Editor, origine identique ; gel de résultats déjà existants. |
| POST .../monitoring/reconcile | Editor ; référence d'historique archivé et liens motivés éventuels. |
| POST .../monitoring/sign | Admin pour TECHNICAL, editor distinct pour BUSINESS ; contrôle côté service. |

Corps stricts et bornés, UUID validés, identités et périmètres côté serveur, réponses privées `no-store`. Aucun chemin libre ou appel shell ; aucune date réelle de paiement acceptée comme saisie HTTP. Les garde-fous de consultation/activation INT04/INT05 restent inchangés.

Sous le workspace, le panneau BIOS affiche : registres candidats, mois matures attestés, état des trois clôtures, cinq premiers blocages puis détails repliables, référence d'extraction ultérieure, observations paginées, dates estimées/réelles séparées, métriques/horizons et attestations. Les actions sont absentes pour un viewer. Le frontend annule les lectures dépassées et ne lance aucun calcul à l'affichage ou à l'actualisation.

Les liens manuels avancés restent un contrat API ; la présente UI ne propose aucune édition de Date paid. Les factures réelles ouvertes servent au suivi des Forecast déjà émis ; aucune prédiction nouvelle du module « Factures en retard » n'est introduite.

Les registres privés utilisent un format versionné `t15-register/1` et les noms de colonnes de suivi historiques dans leur partie `register`. La découverte ne dépend plus d'un glob de fichiers CSV au premier niveau : l'identité en base et les archives privées constituent l'autorité BIOS. Les anciens scripts CSV copiés restent des diagnostics séparés ; ils ne sont ni exécutés ni présentés comme valideurs de maturité/signatures. Aucun fichier de registre existant n'est écrasé.

## 8. Contrôles exécutés et limites de recette

Les tests couvrent :

- invariance de la date prédite et décompte par événement malgré plusieurs scénarios ;
- paiement observé, facture réellement ouverte, Forecast absent, modification, client différent, références ambiguës, double affectation et lien explicite ;
- absence d'imputation, maturité par événement/horizon, nulls et seuils manquants ;
- gel tardif exclu, clôture future refusée, protocole épinglé obligatoire, versions compatibles et trois mois consécutifs ;
- archive chiffrée relue, idempotence par requête et contenu, rollback registre/rapprochement si audit impossible ;
- droits viewer/editor/admin, origine externe, paramètres/corps invalides et refus des dates/signatures fabriquées dans le corps HTTP ;
- attestations distinctes, revue INT08 nécessaire, nouvelles observations exigeant de nouvelles attestations et rejet ultérieur retirant une clôture du bilan ;
- ordre des révisions sans dépendre du timestamp/UUID ; protections en migration et initialisation locale.

Les fixtures sont identifiées SYNTHETIC. Le temps est simulé uniquement dans les tests, jamais accepté en paramètre de production. Les trois clôtures matures artificielles des tests ne sont pas des clôtures métier et ne sont pas importées dans l'application.

Recette navigateur : vrais composants/CSS BIOS, réponses synthétiques dans un banc local sans backend. Vérification des blocages, détail repliable, identifiant invalide refusé, viewer sans actions, thème sombre et affichage séparé des deux dates dans un cas synthétique. Aucun paiement ou résultat de performance de ce banc n'est présenté comme réel.

![INT09 — banc synthétique, absence de preuve réelle maintenue](INT09_APERCU_T15.png)

Le détail chiffré des contrôles est dans `INT09_CONTROLES.json`. Aucun modèle ou fichier Python n'a été modifié ; la suite Python n'a pas été rejouée. Le typage ciblé et les tests PGlite ne remplacent pas un build/une recette de concurrence sur l'hébergement PostgreSQL/worker réel.

Avec les dépendances du projet :

```powershell
pnpm exec vitest run src/modules/payment-prediction src/i18n/messages.test.ts
pnpm test
pnpm exec drizzle-kit check
```

Les configurations locales temporaires `int06-regression.config.mjs`, `int03-full-regression.config.mjs` et `int06-tsconfig.json` dans `C:\Users\User1\Documents\Codex` réutilisent les dépendances déjà installées du projet Opencell_Finance voisin. Aucun téléchargement de dépendance ni migration distante.

## 9. Points restant à valider dans le réel

1. **INT04** : artefact/moteur réellement approuvé et preuve de parité réelle ; une référence de hash n'est pas une approbation.
2. **INT05** : recette du worker supervisé, PostgreSQL partagé, sessions et rôles sur l'hébergement cible.
3. **Protocole T15** : référence d'approbation, seuils d'observation/précision, fraction mature, exclusions et fuseau/fenêtre de gel à fournir/confirmer. Les variables nouvelles restent vides ; aucun seuil métier manquant n'est inventé.
4. **Trois clôtures réelles** : gels contemporains et irréversibles, puis extractions historiques réellement ultérieures et événements suffisamment matures. La préparation du 31/10/2026 ne vaut pas exécution au 26/10/2026.
5. **Correspondances réelles** : références stables ou associations justifiées, cas modifiés/quarantaines traités ou maintenus exclus. Annulation/remplacement non prouvés restent en revue.
6. **Attestations réelles** : administrateur technique et valideur métier distincts, rapport INT08 approuvé et rapport de rapprochement acceptable.
7. **Conclusion statistique** : cohortes représentatives, censures documentées et comparateur figé sur une population commune si l'on veut démontrer un gain. Aucun gain n'est certifié par INT09.

INT10, activation et publication restent hors périmètre. INT09 est une implémentation techniquement recettée ; T15 réel et la fiabilité restent en attente de leurs preuves.

### Bilan chiffré final

- **49 nouveaux tests INT09**, tous réussis.
- **356 tests ciblés** dans 31 fichiers, tous réussis.
- **917 tests applicatifs**, 91 suites réussies et une suite MRR ignorée faute de classeurs réels. L'exécution finale comprend l'épingle d'artefact et l'ordre des révisions.
- Typage TypeScript strict ciblé : réussi.
- Biome : **21 fichiers contrôlés**, aucune correction restante.
- `drizzle-kit check` : réussi ; migrations et initialisation locale vérifiées sur PGlite en test.
- Recette navigateur isolée : états sans preuve, détails, identifiant invalide, viewer et thème sombre ; affichage distinct de l'estimation et de l'observation sur une fixture identifiée SYNTHETIC. Polices locales de remplacement ; ce banc ne remplace pas l'authentification/recette Next.js déployée.

Ces résultats ne valident aucune clôture réelle, aucune performance statistique nouvelle ni la publication du modèle.

