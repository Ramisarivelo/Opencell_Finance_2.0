# INT06 — Interface Forecast conforme au style BIOS

Date : 26/10/2026. Périmètre : INT06 uniquement, sans activation ni publication.

## 1. État livré

Le workspace de prédiction est implémenté dans `src/modules/payment-prediction/ui/`. Il réutilise l'en-tête, les cartes glass, les champs, boutons, badges, alertes, barre de progression et tokens du thème BIOS. Il reste dans le shell existant de l'application, sans réécrire sa navigation.

L'interface comprend :

- Présentation de la source Power BI / Fact_Revenue, avec statut d'actualisation différée plutôt qu'une promesse de temps réel.
- Choix d'un mois de clôture, aperçu de sa dernière date calendaire et bouton de lancement explicite.
- Consultation d'un traitement existant par identifiant, y compris après rafraîchissement de la page.
- État, jalons, tentatives, durée écoulée, dernier état confirmé et prochaine reprise autorisée.
- Actualisation de l'état et annulation réservée à un éditeur, selon les protections INT05.
- Explications des blocages, erreurs traduites et détails techniques repliables.
- Versions française et anglaise, adaptation mobile et respect des thèmes clair/sombre.

Aucun tableau de prédictions, filtre de résultats, revue humaine ou export n'est anticipé : ces éléments relèvent d'INT07/INT08. Aucune date prédite ou métrique de modèle n'est fabriquée pour remplir l'écran.

## 2. Désactivation et blocages INT04/INT05

Deux commandes de configuration restent séparées, avec valeur false dans `.env.example` :

| Variable | Fonction |
|---|---|
| `PAYMENT_PREDICTION_WORKSPACE_ENABLED` | Afficher le workspace à la place de ComingSoon |
| `PAYMENT_PREDICTION_ENABLED` | Autoriser le backend INT05, sous ses autres contrôles |

La première n'active ni l'API de lancement, ni le worker, ni le menu. Sans cette variable, ou si elle est invalide, `/prediction` conserve ComingSoon. Le registre reste `status: soon` et aucun fichier `.env` / `.env.local` réel n'a été modifié.

Le garde serveur `ui/access.ts` conserve explicitement les validations `MODEL_APPROVAL_PENDING` et `WORKER_TARGET_VALIDATION_PENDING`. Son `canLaunch` reste false, même pour un administrateur et même si le backend est configuré. La présence de variables n'est jamais interprétée comme une approbation.

Après réception de preuves réelles, ce garde devra être relié à une décision d'exploitation vérifiée : moteur/version/parité approuvés et worker/base partagée recettés. Aucun bouton ou changement de flag côté navigateur ne lève ces conditions. Les tests du chemin de lancement utilisent exclusivement des autorisations et réponses synthétiques injectées.

La consultation et l'annulation d'un job déjà existant restent soumises aux sessions, rôles et périmètres INT05. Le frontend ne remplace pas cette autorisation serveur.

## 3. Architecture des fichiers

| Fichier | Responsabilité |
|---|---|
| `ui/model.ts` | Métadonnées navigateur strictes, états, fin de mois et durée |
| `ui/access.ts` | Flag de présentation et droits/gardes serveur, sans approbation inventée |
| `ui/controller.ts` | Lancement explicite, GET, suivi borné, annulation et nettoyage |
| `ui/errors.ts` | Correspondance des codes avec des explications traduites |
| `ui/workspace.tsx` | Interface client utilisant les composants et tokens BIOS |
| `src/app/(app)/prediction/page.tsx` | Métadonnées, branche ComingSoon/workspace et rôle serveur |
| `src/i18n/messages/{fr,en}/prediction.json` | Traductions propres au module |
| `src/i18n/messages.ts` | Enregistrement du nouvel espace de noms |

Les schémas et dépôts serveur ne sont pas importés dans le contrôleur navigateur. Aucune clé, donnée historique, référence privée de modèle ou chemin Python n'est transmis dans les props de la page.

## 4. Comportement de la clôture

Le champ natif de type month reprend l'approche des autres modules BIOS. Il permet de parcourir les mois et années sans liste figée 2025/2026/2027 ; les limites 2000–2100 correspondent à INT05.

Aucun mois n'est sélectionné automatiquement et aucune disponibilité de données n'est supposée. La fin de mois est calculée avec une arithmétique calendaire, y compris les années bissextiles. Ce calcul ne définit pas un fuseau métier, ne valide pas une clôture prospective et ne devine aucune date de règlement.

Le POST de lancement, lorsque son autorisation sera acquise, transmet uniquement `{ closingDate }`. Les versions, modèles, périmètres et chemins restent déterminés par le serveur.

## 5. Suivi sans recalcul

- Ouvrir le workspace sans identifiant ne déclenche aucun appel métier.
- Un identifiant dans `?runId=` déclenche seulement un GET après validation locale du format UUID et des droits de lecture.
- Après récupération, seul cet identifiant opaque est conservé dans l'URL. Aucun historique, résultat, montant ou paiement n'est placé dans localStorage/sessionStorage.
- Le GET est renouvelé toutes les deux secondes pendant un état non terminal. Aucune requête de suivi ne fait de POST de lancement.
- Les états COMPLETED, FAILED et CANCELLED arrêtent le polling.
- Les échecs transitoires entraînent au maximum trois lectures en erreur, avec attente croissante ; le suivi se suspend ensuite et propose une actualisation manuelle.
- Les réponses 401/403/404 ou incohérentes arrêtent immédiatement la reprise automatique.
- Une erreur réseau conserve les derniers jalons confirmés et affiche explicitement que cet état est ancien. Le temps écoulé ne fait jamais avancer la barre de progression.
- Changer d'identifiant ou quitter l'écran annule les lectures en cours et les timers ; une réponse tardive ne peut pas remplacer un autre traitement.
- L'annulation est une action explicite. Une erreur ou un rafraîchissement ne relance jamais automatiquement un POST.

Le contrat de métadonnées refuse notamment une autorisation de publication à true, un champ Date paid inattendu, un identifiant différent ou une progression incohérente. Les messages internes et chemins renvoyés par une panne ne sont pas affichés.

## 6. Sens des statuts et erreurs

La barre représente les jalons INT05, pas un pourcentage de durée estimée. La durée est calculée à partir du début et de la fin techniques reçus ; elle n'est pas une mesure d'erreur du modèle.

Un statut COMPLETED confirme seulement la fin technique du traitement. L'écran conserve « Non publié » et ne le transforme pas en validation de fiabilité.

Les HTTP 429 et autres erreurs temporaires d'une tentative remise en file peuvent apparaître avec un avertissement et la date de reprise. Les erreurs finales sont distinguées visuellement. Le code technique est replié ; l'explication et la marche à suivre sont traduites.

Le texte métier rappelle que Date payment expected est l'estimation et que Date paid reste une observation réelle, inconnue lors de la prédiction. Les factures en retard restent hors de ce périmètre.

## 7. Recette exécutée

- **37 tests INT06** : mois/bissextiles, absence de lancement automatique, droits, blocage explicite, polling GET uniquement, arrêt terminal, erreurs bornées, réponse tardive, annulation, nettoyage, métadonnées strictes, rendu FR/EN et garde de page.
- **231 tests ciblés** du module et des traductions réussis.
- **787 tests applicatifs réussis**, 78 fichiers réussis et une suite MRR ignorée faute de classeurs réels.
- Typage strict ciblé de l'interface, page, routes et worker : réussi.
- Biome : 13 fichiers INT06 vérifiés, sans correction restante.

Les tests existants de traduction contrôlent également les clés et arguments ICU de l'espace prediction dans les deux langues.

La recette navigateur a utilisé un banc local isolé à réponses synthétiques, avec les vrais composants et la feuille de style BIOS, sans backend, extraction ou modèle réel :

- affichage clair, sombre et version anglaise ;
- disposition en une colonne à 375 px ;
- saisie du mois au clavier, conversion de septembre 2026 au 30/09/2026 et bouton toujours désactivé ;
- consultation par Entrée, progression reçue, arrivée à COMPLETED et annulation rendue indisponible après terminaison.

La prévisualisation emploie des polices locales de remplacement et n'est pas une recette de déploiement Next.js/authentification sur l'hébergement cible. Les références synthétiques ne représentent aucun paiement ou résultat statistique réel.

Aperçus de recette, avec bandeau explicite :

![Clair — prévisualisation synthétique, module non activé](INT06_APERCU_CLAIR.png)

![Sombre — prévisualisation synthétique, module non activé](INT06_APERCU_SOMBRE.png)

## 8. Reproduction et limites restantes

Depuis un projet disposant de ses dépendances :

```powershell
pnpm exec vitest run src/modules/payment-prediction/ui src/i18n/messages.test.ts
pnpm test
pnpm exec biome check src/modules/payment-prediction/ui "src/app/(app)/prediction/page.tsx" src/i18n/messages.ts
```

Sur ce poste, les configurations temporaires int06-regression.config.mjs, int03-full-regression.config.mjs et int06-tsconfig.json dans `C:\Users\User1\Documents\Codex` résolvent les dépendances déjà installées dans le projet Opencell_Finance voisin. Aucun téléchargement ni changement de dépendance n'a été réalisé. Le banc de prévisualisation est distinct du projet applicatif et n'active aucun flag réel.

Restent à réaliser avant activation : approbation/parité réelle INT04, recette PostgreSQL/worker INT05 sur la cible, raccordement du garde d'exploitation à ces preuves et recette de l'application déployée avec ses sessions et ses rôles réels. Les résultats/filtres détaillés INT07 et les exports/validation INT08 sont des tâches séparées.

Décision INT06 : interface préparée et recette locale réussie. Aucun module, moteur ou flux de publication activé ; aucune prédiction réelle générée.

## Correction INT06 réalisée avec INT07 — 26/10/2026

Ajout du filtre Tous les scénarios / BC / SF et d'une recherche globale unique, complétés par statut, méthode et taille de page. Présentation sur une ligne lorsque la largeur du conteneur le permet, avec retour adapté sur petit écran. Les filtres concernent exclusivement la consultation des résultats, sans lancement ni modification de l'extraction. Détails, contrôles et limites : [INT07_RESULTATS_FILTRES.md](INT07_RESULTATS_FILTRES.md). Les blocages INT04/INT05 et les flags désactivés sont conservés ; INT08 reste distincte.
