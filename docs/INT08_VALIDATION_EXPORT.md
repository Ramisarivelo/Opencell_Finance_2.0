# INT08 — Validation humaine et exports privés

Date : 26/10/2026. Périmètre : INT08 uniquement, après INT07.

## Décision technique

La revue humaine et l'export Excel sont implémentés. Ils opèrent sur des résultats gelés d'un traitement terminé, avec les mêmes contrôles d'accès et de périmètre qu'INT07. Ils ne lancent ni extraction ni modèle.

**La décision humaine porte sur le rapport, pas sur la fiabilité du moteur ou l'autorisation de publication.** Elle ne résout pas les exceptions. Même si le rapport est APPROVED, `publicationAuthorized` reste false. Les gardes INT04/INT05 et les flags désactivés sont conservés. Le menu reste « soon ». Aucun résultat réel n'a été publié ou généré pendant INT08.

## 1. Règles de revue

- États : PENDING lorsqu'aucune décision n'existe, puis APPROVED ou REJECTED.
- Consultation : viewer autorisé dans le périmètre serveur. Enregistrement : editor/admin autorisé, session authentifiée et origine identique obligatoire.
- Motif obligatoire de 10 à 2 000 caractères, case de confirmation explicite de l'absence d'autorisation de publication.
- La décision couvre **tout le traitement canonique**, indépendamment des filtres de consultation. L'interface le précise.
- Le rapport complet, ordonné par événement et scénario, est haché avec ses identifiants, arrêté et versions. Le navigateur renvoie cette empreinte et la décision précédente attendue ; une revue périmée est refusée (409).
- Chaque décision conserve auteur issu de la session, date UTC, motif, empreinte, décision précédente et clé de requête. Aucune identité ou autorisation ne vient du corps HTTP.
- Verrou transactionnel du run canonique : deux décisions concurrentes fondées sur la même révision ne s'écrasent pas. Une nouvelle clé sur une révision ancienne est refusée. Une double soumission identique réutilise la décision ; une même clé avec un autre contenu est refusée.
- L'historique est append-only. Les 20 dernières décisions sont présentées dans leur chaîne de succession, et non déduites d'une égalité d'horodatages. Toutes les décisions restent conservées.
- Décision et audit sont enregistrés dans une seule transaction. Si l'audit échoue, la décision est annulée.

Aucune correction manuelle de date n'est autorisée dans cette implémentation. Les champs de correction et les champs supplémentaires sont refusés. Une éventuelle correction future devra rester séparée de l'original, avec une autorisation et des règles propres. Aucun champ Date paid n'est créé ou modifié.

## 2. Export ExcelJS

`GET /api/prediction/runs/[runId]/export` produit un **brouillon privé non publié**, y compris en état PENDING ou REJECTED. Ce téléchargement n'est pas une publication ni un transfert vers Power BI/Pennylane.

Le classeur contient :

1. **Résultats** : toutes les lignes correspondant aux filtres, et pas uniquement la page visible ; client/projet/code/scénario, identifiants, dates source, estimation, délai/méthode/statut, raisons, support historique, montant/devise et éventuels scores/intervalles reçus.
2. **Exceptions** : lignes filtrées non ESTIMATED, avec leurs raisons et estimations absentes préservées.
3. **Traçabilité** : avertissement non publié, job public et run canonique, clôture, versions, filtres normalisés, effectifs distincts, montants séparés par scénario/devise, décision humaine capturée, acteur/date de préparation, identifiant d'export, empreinte du contenu filtré et hashes/horodatages des snapshots disponibles. La décision humaine reste celle du run entier, pas une approbation spécifique du sous-ensemble filtré.

Les dates sont de vraies cellules Excel à minuit UTC, formatées jj/mm/aaaa ; les valeurs absentes restent vides. La date attendue source et la date de paiement estimée occupent des colonnes distinctes. Les dates restent identiques entre scénarios selon les contrôles INT07 ; aucune estimation n'est fabriquée pour une exception.

Les textes sont des chaînes, sans formule ni lien actif. Les débuts de texte pouvant ressembler à une formule (`=`, `+`, `-`, `@`, y compris après espace) sont neutralisés par une apostrophe. Les grandes valeurs monétaires à partir de 1 000 000 000 000 restent du texte décimal exact pour éviter la perte de précision Excel ; les montants ordinaires sont numériques avec deux décimales. Les scénarios et devises ne sont pas additionnés entre eux.

Le fichier porte un nom serveur contenant « brouillon », la clôture et un identifiant aléatoire ; il ne contient aucune clé d'API, archive source brute ou date réelle de paiement. L'identité de l'auteur de la revue et de l'export constitue une donnée privée de traçabilité.

## 3. Limites de taille et archive durable

Le service parcourt toutes les pages de résultats, avec ordre stable et contrôle de complétude. Limites explicites : **10 000 lignes**, **16 Mo de JSON structuré intermédiaire**, **3 500 000 octets de fichier Excel**. Un dépassement est refusé (413), jamais tronqué ou annoncé réussi.

L'export peut être affiné par les filtres INT07 ; la pagination affichée ne limite pas l'export. Un rapport complet trop volumineux reste non révisable via la revue globale actuelle : il ne peut pas être approuvé partiellement par un filtre. Un export brouillon filtré reste disponible même si la revue complète n'est pas chargée. Au-delà de ces limites, une génération asynchrone d'exports volumineux sera un travail distinct, pas une augmentation silencieuse de la limite.

Chaque fichier effectivement préparé est chiffré via le mécanisme privé INT03 AES-256-GCM et archivé avec sa valeur base64 et son SHA-256 exact. L'archive et l'audit sont insérés dans la même transaction ; un échec ne renvoie aucun fichier au navigateur. La clé d'archive existante est nécessaire et n'est pas créée automatiquement. Le journal contient identifiant d'export, acteur, périmètre, job/run, filtres, effectif, revue capturée et empreinte du fichier.

L'action d'audit est `report.export.prepared` : elle prouve la préparation archivistique du fichier avant réponse HTTP, **pas la réception ou la lecture du fichier par l'utilisateur**. Le hash du fichier figure dans l'audit et l'en-tête HTTP, pas à l'intérieur du fichier lui-même (ce qui créerait une autoréférence).

Les réponses sont `private, no-store`, avec nom de fichier sûr et `nosniff`. Aucun lien public ou route de lecture libre d'archive n'est ajouté. Le téléchargement n'est pas autorisé sans session/périmètre valides.

## 4. Interface BIOS

Sous les résultats et leur pagination :

- décision courante, acteur, horodatage UTC et motif ;
- décision motivée et confirmation explicite pour editor/admin ;
- historique repliable ;
- export brouillon Excel et actualisation de la revue.

Un lecteur voit la décision et le téléchargement, sans formulaire d'enregistrement. Les requêtes de revue sont bornées et annulées lors d'un changement de traitement ; une réponse ancienne ne remplace pas l'état d'un autre run. Un verrou navigateur limite les doubles clics, et la clé de requête reste réutilisable après une réponse perdue tant que le contenu ne change pas.

Les traductions FR/EN, les composants et styles BIOS, et le thème sombre sont conservés. Aucun lancement automatique lors de la revue, de l'actualisation ou du téléchargement.

## 5. Fichiers concernés

- `src/modules/payment-prediction/review-contracts.ts` : schémas stricts du formulaire et de la lecture.
- `src/modules/payment-prediction/review.ts` : collecte complète bornée, empreinte, revue idempotente, verrou, historique et audit.
- `src/modules/payment-prediction/report-export.ts` : export privé, chiffrage et audit transactionnels.
- `src/modules/payment-prediction/export/workbook.ts` : classeur ExcelJS et neutralisation des formules.
- `src/app/api/prediction/runs/[runId]/review/route.ts` : GET viewer / POST editor.
- `src/app/api/prediction/runs/[runId]/export/route.ts` : GET privé journalisé.
- `src/modules/payment-prediction/ui/review-export-panel.tsx` : revue et téléchargement ; montage dans `results-workspace.tsx` et propagation du droit editor depuis `workspace.tsx`.
- Traductions FR/EN et erreurs UI associées.
- `src/lib/db/schema/payment-prediction.ts`, migration `drizzle/0012_prediction_review.sql`, snapshot et journal Drizzle : table append-only des décisions.

La migration reprend les gardes d'immutabilité INT03 et révoque l'accès PUBLIC/powerbi_reader. Elle a été générée et testée **localement sur PGlite uniquement**, sans migration distante. Les changements antérieurs du projet ont été conservés.

## 6. Contrôles exécutés

Les tests synthétiques couvrent notamment :

- décision en attente, approbation, rejet et chaîne conservée au-delà de 20 décisions ;
- refus viewer, session absente, origine externe, autre périmètre et corps supplémentaire/trop grand ;
- double soumission, révision périmée, clé réutilisée avec un autre contenu, empreinte incorrecte ;
- immutabilité SQL et rollback lors d'un échec d'audit ;
- pagination complète à 110 lignes malgré une demande de page 2/25, export BC, noms des trois feuilles ;
- vraies dates, source et estimation séparées, montants/date/confiance absents, grande valeur décimale exacte ;
- absence de formule/hyperlien actif, archive déchiffrée identique aux octets du téléchargement, hash et audit ;
- refus de dépassement et refus d'un changement de compte entre pages ;
- rendu FR/EN et absence de formulaire tant que la revue n'est pas reçue.

Les fixtures sont synthétiques et ne prouvent aucune performance réelle du modèle. Les tests de concurrence via verrou et révisions doivent également être recettés sur le PostgreSQL partagé cible avec de vraies sessions simultanées ; PGlite local ne remplace pas cette recette.

Recette navigateur isolée : approbation puis rejet motivé, historique conservé, bouton désactivé sans motif/confirmation ; lecteur sans formulaire, export disponible, thème sombre. Le banc utilise les vrais composants/CSS, mais des réponses synthétiques sans backend réel. Le contenu du fichier et l'archive sont vérifiés par les tests SQL/ExcelJS, pas par un téléchargement de données réelles dans ce banc.

![INT08 — recette synthétique, aucune donnée ou prédiction réelle](INT08_APERCU_REVUE.png)

Les chiffres finaux de tests et les limites de recette sont consignés dans `INT08_CONTROLES.json`. Aucun code Python ou modèle n'a été modifié ; les tests Python ne sont pas rejoués pour INT08.

Reproduction avec les dépendances disponibles :

```powershell
pnpm exec vitest run src/modules/payment-prediction src/i18n/messages.test.ts
pnpm test
pnpm exec drizzle-kit check
```

Sur ce poste, les configurations temporaires `int06-regression.config.mjs`, `int03-full-regression.config.mjs` et `int06-tsconfig.json` de `C:\Users\User1\Documents\Codex` utilisent les dépendances déjà installées dans Opencell_Finance. Aucun téléchargement de dépendance. Le typage ciblé ne vaut pas build complet sur l'hébergement cible.

## 7. Ce qui reste à valider avant activation

1. **INT04** : manifeste réel approuvé, moteur/artefacts épinglés et preuve de parité réelle.
2. **INT05** : recette du PostgreSQL partagé, du worker supervisé et du déploiement cible.
3. Migration INT08 et clés d'archives à déployer dans l'environnement autorisé, puis recette des sessions/rôles/périmètres, exports privés, concurrence et temps de réponse sur les volumes réels.
4. Aucune revue de rapport ne remplace les preuves de fiabilité et les validations prospectives. INT09 reste une tâche séparée.

Décision : INT08 implémentée et contrôlée localement, sans activation ni publication.

### Bilan chiffré de l'exécution finale

- **38 nouveaux tests INT08**, tous réussis.
- **309 tests ciblés** dans 27 fichiers, tous réussis.
- **865 tests applicatifs** ; 86 suites réussies, une suite MRR ignorée faute de classeurs réels. Cette dernière exécution porte sur le code fonctionnel final.
- Typage TypeScript strict ciblé : réussi.
- Biome : **17 fichiers contrôlés**, aucune correction restante.
- `drizzle-kit check` : réussi ; migration locale PGlite exécutée par les tests, sans déploiement distant.

Ces résultats valident l'implémentation locale d'INT08, pas la qualité statistique du moteur, l'approbation d'un artefact réel ou le déploiement cible.
