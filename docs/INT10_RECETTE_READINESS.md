# INT10 — Recette finale et readiness

Date : 27/10/2026. Cette tâche prépare la décision d’activation sans modifier les flags et sans publier.

## Implémentation

Le module `src/modules/payment-prediction/readiness.ts` évalue séparément :

- INT04 : hash du manifeste, référence d’approbation et parité réelle ;
- INT05 : référence du worker, PostgreSQL partagé et smoke test cible ;
- INT09 : suivi prospectif facultatif pour le pilote ; les trois clôtures ne sont requises que pour la validation de fiabilité et la publication ;
- recette applicative : tests, typage, build et suite Python ;
- opérations : plan de migration relu et rollback disponible.

Le résultat est strictement en lecture seule. Il expose les blocages, les avertissements et un runbook. Même si toutes les preuves hypothétiques sont présentes, il conserve `canLaunch=false`, `moduleActivated=false` et `publicationAuthorized=false`. L’autorisation explicite d’activation reste une étape humaine distincte.

Les références sont lues depuis la configuration privée ; un hash seul ne vaut pas approbation. Les flags existants ne sont jamais interprétés comme une validation.

## Résultat actuel

Les faits réels disponibles restent insuffisants :

- INT04 : manifeste approuvé et parité réelle absents ;
- INT05 : worker/base partagée cible non recettés ;
- INT09 : suivi prospectif non provisionné ; cela reste un avertissement pour le pilote et un blocage uniquement pour la validation de fiabilité/publication ;
- build complet, suite Python de la version BIOS et recette d’infrastructure cible non établis dans cette tâche ;
- l’app reste en ComingSoon, avec `PAYMENT_PREDICTION_ENABLED=false` et `PAYMENT_PREDICTION_WORKSPACE_ENABLED=false`.

Le statut readiness reste **BLOCKED** tant que INT04/INT05 et les contrôles applicatifs ne sont pas validés. T15 ne bloque plus le pilote historique.

## Contrôles INT10

- 4 tests unitaires ciblés du readiness : réussis ;
- régression applicative complète finale : **918 tests réussis**, 91 suites réussies et une suite MRR ignorée faute de classeurs réels ;
- les tests INT03/INT05 utilisent maintenant `PREDICTION_TEST_TEMP_ROOT` avec `C:\Users\User1\Documents\Codex\prediction-test-temp` pour éviter les chemins sandbox Windows ; les 3 tests passent ;
- typage TypeScript ciblé : réussi ;
- `canLaunch`, `moduleActivated` et `publicationAuthorized` restent faux ;
- aucune migration distante, extraction, prédiction ou publication ;
- le rapprochement T15 INT09 reste un suivi prospectif facultatif ; il ne conditionne pas le pilote historique et ne remplace pas une validation de fiabilité.

## Runbook après déblocage

1. Vérifier les preuves signées INT04, INT05 et INT09.
2. Relire le plan SQL et tester l’infrastructure cible.
3. Rejouer build, tests applicatifs et Python sur le commit candidat.
4. Obtenir les signatures technique et métier.
5. Autoriser séparément le backend puis l’interface.
6. Surveiller le premier run et conserver le rollback sans supprimer les archives.

Conclusion : INT10 est implémentée comme contrôle de readiness non mutatif. L’intégration et la publication restent bloquées sans données ni approbations réelles.
