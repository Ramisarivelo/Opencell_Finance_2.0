# Guide utilisateur final — Opencell Finance

**Version documentaire :** 1.1  
**Date :** 7 décembre 2026  
**Public :** utilisateurs métier, éditeurs et administrateurs de l’application

## Sommaire

- [1. Objet et statut de ce guide](#1-objet-et-statut-de-ce-guide)
- [2. Accès à l’application](#2-accès-à-lapplication)
- [3. Comprendre les rôles](#3-comprendre-les-rôles)
- [4. Navigation générale](#4-navigation-générale)
- [5. Prévision de revenus (MRR)](#5-prévision-de-revenus-mrr)
- [6. Base de facturation](#6-base-de-facturation)
- [7. Écritures de cut-off](#7-écritures-de-cut-off)
- [8. Factures en retard](#8-factures-en-retard)
- [9. Base clients](#9-base-clients)
- [10. Sources de données](#10-sources-de-données)
- [11. Gestion des accès](#11-gestion-des-accès)
- [12. Prédiction du délai de règlement](#12-prédiction-du-délai-de-règlement)
- [13. Erreurs fréquentes et solutions vérifiées](#13-erreurs-fréquentes-et-solutions-vérifiées)
- [14. Bonnes pratiques](#14-bonnes-pratiques)
- [15. Éléments à confirmer et captures](#15-éléments-à-confirmer-et-captures)
- [16. Sources examinées](#16-sources-examinées)
- [17. Vue d'ensemble des modules et prérequis](#17-vue-densemble-des-modules-et-prérequis)
- [18. Repères métier pour lire les résultats](#18-repères-métier-pour-lire-les-résultats)
- [19. États, publications et opérations sensibles](#19-états-publications-et-opérations-sensibles)
- [20. Liste de contrôle avant les opérations importantes](#20-liste-de-contrôle-avant-les-opérations-importantes)
- [21. Documentation complémentaire](#21-documentation-complémentaire)
- [Historique du document](#historique-du-document)

## 1. Objet et statut de ce guide

Ce guide décrit les parcours utilisateur identifiés dans les pages, composants et libellés français du
code d’Opencell Finance. Il vise à expliquer les actions disponibles sans demander au lecteur de
connaissances en programmation.

### Statut des informations

| Mention | Signification |
|---|---|
| **Confirmé dans le code** | Le parcours, le contrôle ou le libellé existe dans les sources examinées. |
| **À vérifier dans l’interface** | Le parcours est documenté à partir du code, mais n’a pas été exécuté dans un navigateur. |
| **Dépend de la configuration** | La disponibilité dépend des droits, des connexions ou des paramètres de l’environnement. |

**Limite importante :** l’interface n’a pas pu être ouverte dans cet environnement. Le lancement
local a été interrompu par Next.js avant qu’une page soit accessible. Aucune capture d’écran réelle
n’a donc été produite et aucun parcours utilisateur n’est présenté comme testé de bout en bout.
Les libellés ci-dessous proviennent des traductions françaises du dépôt. L’adresse de production,
les données affichées et la configuration active doivent être confirmées par l’équipe Opencell.

## 2. Accès à l’application

### 2.1 Prérequis

- Un compte Microsoft professionnel est nécessaire pour se connecter.
- Un accès applicatif doit avoir été accordé par un administrateur Opencell.
- Certaines actions nécessitent le rôle **Éditeur** ou **Administrateur**.
- Les modules qui interrogent Pennylane ou Power BI nécessitent une configuration active de ces
  connexions. Leur disponibilité ne peut pas être déduite du seul accès à l’application.

L’adresse Web de l’environnement de production n’est pas définie dans le code analysé : demandez-la
à votre administrateur.

### 2.2 Connexion

1. Ouvrez l’adresse de l’application fournie par votre équipe.
2. Sur l’écran **Connexion**, choisissez **Se connecter avec Microsoft**.
3. Authentifiez-vous avec votre compte Microsoft professionnel.
4. Après connexion, l’application ouvre le module **Base de facturation** par défaut.

Si l’authentification est refusée ou interrompue, réessayez. Si l’écran indique que votre compte
n’a pas accès à Opencell Finance, demandez à un administrateur de vous accorder un rôle.

### 2.3 Déconnexion, langue et thème

Le menu du compte se trouve en haut à droite. Ouvrez-le pour :

- choisir le thème **Auto**, **Clair** ou **Sombre** ;
- choisir la langue **Français** ou **English** ;
- sélectionner **Se déconnecter** pour terminer la session.

Le menu et ces choix sont confirmés dans le composant de navigation. Leur rendu visuel n’a pas été
observé en direct.

## 3. Comprendre les rôles

|      Rôle affiché      | Capacités décrites dans l’application |
|------------------------|---------------------------------------|
| **Lecteur** (`viewer`) | Consulte les modules et leurs données. Une bannière rappelle le mode lecture seule. Des exports locaux restent disponibles lorsque le module les propose. |
| **Éditeur** (`editor`) | Dispose des droits de consultation et peut effectuer les saisies ou opérations métier autorisées. Peut notamment lancer le calcul rapide des délais de règlement. |
| **Administrateur** (`admin`) | Dispose des droits éditeur et peut gérer les accès. Certaines opérations Pennylane restent soumises à la configuration de l’intégration. |

Les contrôles de droits sont appliqués par l’application, pas seulement par l’affichage des boutons.
Un utilisateur sans rôle applicatif voit un message **Accès non autorisé** et peut se déconnecter.
La page **Gestion des accès** est réservée aux administrateurs.

## 4. Navigation générale

Sur ordinateur, la navigation se trouve dans la barre latérale. Elle est organisée en sections :

| Section | Modules |
|---|---|
| **Facturation** | Prévision de revenus ; Base de facturation |
| **Clôture** | Écritures de cut-off |
| **Recouvrement** | Factures en retard ; Prédiction du délai de règlement |
| **Données** | Base clients ; Sources de données |
| **Administration** | Gestion des accès (administrateurs uniquement) |

Sur un écran étroit, ouvrez la navigation avec le bouton de menu en haut à gauche. Sur ordinateur,
la barre latérale peut être repliée ou dépliée par son bord droit. Le fil d’Ariane de la barre
supérieure indique le module courant.

Le chemin d’accueil `/` redirige vers **Base de facturation**. Les adresses de routes suivantes
sont celles définies dans l’application :

| Module | Chemin |
|---|---|
| Prévision de revenus | `/mrr` |
| Base de facturation | `/facturation` |
| Écritures de cut-off | `/cut-off` |
| Factures en retard | `/retards` |
| Prédiction du délai de règlement | `/prediction` |
| Base clients | `/clients` |
| Sources de données | `/donnees` |
| Gestion des accès | `/acces` |

## 5. Prévision de revenus (MRR)

Ce module gère les versions de prévision, les scénarios, les lignes MRR, les prestations
Professional Services et les contrôles associés.

### 5.1 Créer ou ouvrir une version

1. Ouvrez **Prévision de revenus**.
2. Dans la liste des versions, sélectionnez une version existante pour la consulter ou la reprendre.
3. Pour créer une version, choisissez **Nouveau MRR**, puis le point de départ proposé :
   - **MRR vide** pour saisir les lignes ;
   - **À partir de Power BI** pour charger les données disponibles ; cette option nécessite un
     instantané Fact_Revenue actualisé ;
   - **Importer un classeur Excel** pour charger un classeur reconnu ;
   - **Dupliquer une version** pour démarrer à partir d’une version existante.
4. Vérifiez le mois de clôture et le contenu du brouillon avant de le modifier.

Le code reconnaît notamment les formats « MRR final », v6 à trois scénarios et v2 historique pour
l’import MRR. Le fichier est lu dans le navigateur.

### 5.2 Travailler dans une version

Choisissez le **Scénario** et l’**Exercice** dans les sélecteurs de la version. Les onglets sont :

- **Tableau de bord** : indicateurs, évolution et pont du MRR ;
- **Lignes MRR** : lignes d’abonnement et montants mensuels ;
- **Clients** : lecture des données par client ;
- **Professional Services** : lignes de prestations ;
- **Historique et contrôles** : journal, anomalies et vérifications.

Dans un brouillon, un éditeur peut ajouter ou modifier des lignes et des mouvements, modifier les
scénarios, gérer l’horizon, saisir les prestations et changer le mois de clôture. Les changements
du mois de clôture peuvent remplacer les prévisions qui deviennent des mois réels : l’écran demande
confirmation avant cette opération.

Le bouton **Exporter** produit un classeur. Il ne valide pas la version.

### 5.3 Valider une version

1. Ouvrez **Historique et contrôles** et examinez les éléments signalés.
2. Corrigez les contrôles bloquants du brouillon.
3. Choisissez **Valider la version**, puis confirmez.

Une version validée est figée. Pour la faire évoluer, créez la version suivante à partir de celle-ci.
Les brouillons peuvent être renommés, archivés lorsque leur état le permet, ou supprimés par un
éditeur. L’archivage conserve la version ; la suppression d’un brouillon est définitive.

**Sources de référence :** [page MRR](<../src/app/(app)/mrr/page.tsx>),
[workspace MRR](../src/modules/mrr/workspace.tsx),
[libellés français MRR](../src/i18n/messages/fr/mrr.json).

## 6. Base de facturation

La Base de facturation est un assistant en quatre étapes. Elle utilise une version MRR validée ou
un classeur importé pour préparer les lignes de revenus prévisionnels.

### Étape 1 — Source

1. Choisissez **Depuis un MRR validé** et sélectionnez une version, ou choisissez **Depuis un import**.
2. Pour l’import, déposez un fichier ou choisissez **Choisir un fichier**. Les formats acceptés par
   l’interface sont `.xlsx` et `.xlsm`, jusqu’à 30 Mo.
3. Vérifiez le **Mois de clôture**. Il est prérempli lorsque la source le contient ; sinon, saisissez-le.

Le classeur est lu dans le navigateur. La source n’est pas envoyée avant la génération.

### Étape 2 — Vérification

Passez en revue les chiffres, les anomalies et les points à compléter. Les anomalies bloquantes
empêchent de poursuivre vers la génération. Si un complément est proposé, renseignez les
informations applicables, par exemple le client facturé, le taux de TVA, le délai de paiement, la
périodicité ou la date d’ancrage, puis enregistrez-le.

### Étape 3 — Paramètres

- Choisissez **Tous les scénarios** ou sélectionnez ceux à générer.
- Choisissez le mode de délai de paiement présenté : **Par client**, **Global** ou **Modèle**.
- Activez ou désactivez **Exiger des lignes complètes avant export** selon la procédure métier.
- Vérifiez le résumé affiché : scénarios, nombre de lignes, total HT et mode de délai.

Le mode strict bloque la génération lorsque les lignes sont incomplètes. Les réglages sont conservés
dans la session du navigateur.

### Étape 4 — Génération

Vérifiez le nombre de lignes et de scénarios. Selon les droits et la configuration, les actions
disponibles peuvent permettre de :

- télécharger `Revenue.xlsx`, globalement ou par scénario ;
- ouvrir l’explorateur, parcourir et modifier certaines cellules avant la sortie ;
- publier vers Neon puis demander l’actualisation du modèle Power BI.

**Important :** exporter un classeur et publier les prévisions sont deux opérations différentes.
La publication remplace le jeu actif du même mois selon les règles de l’application ; vérifiez la
période et les scénarios avant de confirmer.

**Sources de référence :** [page de facturation](<../src/app/(app)/facturation/page.tsx>),
[workspace de facturation](../src/modules/billing/workspace.tsx),
[étape Source](../src/modules/billing/ui/step-source.tsx),
[étape Paramètres](../src/modules/billing/ui/step-settings.tsx),
[étape Génération](../src/modules/billing/ui/step-generate.tsx),
[libellés français](../src/i18n/messages/fr/billing.json).

## 7. Écritures de cut-off

Le module comprend une section **Accruals** pour les FAE et AAE, puis une section **Deferred
revenue** pour les PCA. Le mois de clôture se choisit dans l’en-tête de chaque section.

### 7.1 FAE et AAE

1. Dans **Accruals**, vérifiez le mois et les lignes du brouillon.
2. Filtrez l’affichage sur toutes les lignes, **FAE** ou **AAE**.
3. Pour une FAE vide, le module peut reprendre les lignes du grand livre Pennylane. Selon la source
   disponible, il propose aussi de charger la base FAE Power BI/Neon, de reprendre une clôture
   précédente ou de partir de zéro.
4. Ajoutez ou modifiez les lignes dans la grille. Examinez les statuts, avertissements, montants et
   contrôles affichés.
5. Enregistrez le brouillon avant de générer une écriture.
6. Utilisez **Exporter** pour choisir l’export de saisie ou l’export de l’écriture. L’export de
   l’écriture est indisponible lorsque les contrôles requis ne sont pas satisfaits.
7. Pour préparer une écriture Pennylane, ouvrez l’étape **Écriture Pennylane**, relancez le contrôle
   des écritures existantes si nécessaire, puis examinez l’aperçu avant toute confirmation.

Le module vérifie notamment l’équilibre et la présence d’écritures existantes. Si Pennylane est en
lecture seule ou en simulation, la confirmation ne crée pas d’écriture réelle. Si les écritures sont
activées, la publication dans Pennylane est une opération comptable : ne la confirmez qu’après
validation de la période et du contenu par les responsables habilités.

### 7.2 PCA

1. Dans **Deferred revenue**, sélectionnez le mois.
2. Si une extraction est nécessaire, ouvrez le bloc de contrôle/extraction Pennylane.
3. Choisissez la fenêtre d’extraction proposée (36 mois par défaut), puis **Extraire les factures
   clients**. Une extraction interrompue peut afficher **Reprendre l’extraction** ; pendant son
   exécution, **Arrêter après ce lot** est proposé.
4. Examinez le résultat, les lignes retenues et les éléments mis en quarantaine.
5. Corrigez ou complétez la grille et consultez les contrôles PCA.
6. Enregistrez le brouillon, puis exportez la saisie ou l’écriture selon le besoin.
7. Pour une écriture Pennylane, suivez le même contrôle d’existence et le même aperçu que pour les
   autres écritures.

Les libellés peuvent afficher **Simulation** lorsqu’une écriture réelle n’est pas autorisée par la
configuration. Les exports Excel ne publient pas une écriture dans Pennylane.

**Sources de référence :** [page cut-off](<../src/app/(app)/cut-off/page.tsx>),
[workspace cut-off](../src/modules/cutoff/workspace.tsx),
[section Accruals](../src/modules/cutoff/ui/accruals-section.tsx),
[section PCA](../src/modules/cutoff/ui/pca-section.tsx),
[aperçu et publication](../src/modules/cutoff/ui/entry-panel.tsx),
[extraction PCA](../src/modules/cutoff/ui/pca-panel.tsx),
[libellés français](../src/i18n/messages/fr/cutoff.json).

## 8. Factures en retard

Le module présente les factures Pennylane échues et impayées, permet de renseigner la date de
paiement attendue et fournit un export Excel.

### 8.1 Actualiser et trouver une facture

1. Ouvrez **Factures en retard**. La page affiche les indicateurs, l’ancienneté des retards et la
   date de la dernière synchronisation.
2. Choisissez **Actualiser** pour lancer une synchronisation incrémentale. Selon la configuration,
   une synchronisation peut également démarrer automatiquement lorsque les données sont à actualiser.
3. Pour une lecture complète, ouvrez **Plus d’actions**, puis choisissez **Resynchroniser tout**.
4. Utilisez les filtres **À traiter**, **Traité** ou **Toutes**, ainsi que la recherche par facture
   ou client.

Si Pennylane n’est pas configuré, la page indique que la synchronisation est indisponible. Contactez
un administrateur plutôt que de tenter de modifier la configuration depuis ce module.

### 8.2 Saisir et valider une date attendue

1. Cochez une ou plusieurs factures.
2. Pour proposer une date, utilisez l’une des règles **échéance + 30 j**, **+ 60 j**, **+ 90 j**,
   ou saisissez un délai personnalisé de 0 à 730 jours puis choisissez **Appliquer**.
3. Vous pouvez aussi modifier directement la cellule **Paiement attendu** : saisissez une date
   au format `jj/mm/aaaa` ou utilisez le calendrier.
4. Examinez les alertes, notamment les dates attendues antérieures au mois en cours.
5. Choisissez **Valider la sélection** pour enregistrer les changements.
6. Consultez l’historique d’une facture avec son bouton d’historique.

Une date modifiée reste une proposition jusqu’à sa validation. En cas de conflit, actualisez la
liste puis vérifiez de nouveau la facture avant de recommencer. Une facture soldée ou retirée pendant
le traitement doit également être actualisée.

**Exporter Excel** télécharge les lignes actuellement visibles après les filtres et la recherche.
La date attendue validée est ensuite disponible pour la lecture par Power BI.

**Sources de référence :** [page retards](<../src/app/(app)/retards/page.tsx>),
[workspace retards](../src/modules/overdue/workspace.tsx),
[table et saisie des dates](../src/modules/overdue/overdue-table.tsx),
[libellés français](../src/i18n/messages/fr/overdue.json).

## 9. Base clients

La base distingue le **client final** (utilisateur du produit), le **client facturé** (entité à
laquelle la facture est envoyée) et la **ligne de facturation** qui les relie.

### 9.1 Onglets et recherche

Les onglets sont :

- **Lignes de facturation** : recherchez un client, un code, un projet ou un produit ; filtrez par
  type de ligne, statut ou donnée manquante. Les colonnes comprennent notamment le client final,
  le client facturé, le code, la périodicité, la première facturation, la TVA et le délai ;
- **Clients finaux** : consultez les fiches et, pour les éditeurs, créez un client final ;
- **Clients facturés** : consultez les entités de facturation et, pour les éditeurs, créez-en une ;
- **Rapprochement** : examinez les doublons probables et les clients du MRR sans fiche ;
- **Import et construction** : construisez ou importez la base ;
- **Historique** : consultez les modifications enregistrées.

Les indicateurs en haut de page ouvrent également certains onglets ou filtrent les lignes à
compléter.

### 9.2 Modifier une fiche ou une ligne

1. Ouvrez l’onglet concerné et recherchez le client ou la ligne.
2. Ouvrez la fiche d’un client final ou facturé pour consulter ou modifier ses informations, alias
   et liens associés.
3. Dans **Lignes de facturation**, utilisez **Ajouter une ligne** pour ajouter une relation. Les champs
   d’identité comprennent le client final, le type (MRR ou PS), le code long, le code projet, le
   projet et le produit.
4. Les informations telles que la périodicité, la première facturation, la TVA, le délai, le client
   facturé et le statut peuvent être modifiées directement dans la grille lorsqu’elles sont
   disponibles.
5. Enregistrez puis vérifiez les indicateurs de données manquantes.

Le rapprochement n’effectue pas automatiquement les fusions. Une fusion de fiches est irréversible :
choisissez la fiche à conserver et vérifiez le récapitulatif avant confirmation.

### 9.3 Construire, importer et exporter

- **Construire la base** utilise l’instantané Fact_Revenue et les autres sources disponibles pour
  créer ou enrichir les clients et lignes. Les valeurs déjà saisies ne sont pas écrasées par une
  relance de la construction.
- Le classeur Excel de référence peut être facultatif selon le parcours affiché.
- Dans le panneau Excel, choisissez **Exporter la base** pour récupérer le classeur, corrigez-le,
  puis **Importer** pour charger les données structurées. Les en-têtes français ou anglais sont
  reconnus par le traitement.
- Le fichier Excel est lu dans le navigateur ; ce sont les données structurées qui sont envoyées
  au serveur.

**Sources de référence :** [page clients](<../src/app/(app)/clients/page.tsx>),
[workspace clients](../src/modules/clients/workspace.tsx),
[grille de lignes](../src/modules/clients/ui/lines-grid.tsx),
[panneau de construction](../src/modules/clients/ui/build-panel.tsx),
[panneau Excel](../src/modules/clients/ui/excel-panel.tsx),
[guide de la base clients](../docs/base-clients.md),
[libellés français](../src/i18n/messages/fr/clients.json).

## 10. Sources de données

La page **Sources de données** présente les statuts de Microsoft Entra ID, Power BI, Fact_Revenue,
Pennylane et de la base. Elle indique notamment la date et le volume du dernier instantané
Fact_Revenue lorsqu’il existe.

### Actualiser les factures

Choisissez **Actualiser les factures** pour lancer l’actualisation Fact_Revenue lorsque le bouton
est affiché et que votre rôle le permet. La page affiche l’avancement ou un message de résultat.

### Exporter une table Power BI

Les exports proposés sont **Fact_Revenue** et **Fact_Revenue_Monthly**. Choisissez le bouton
correspondant et attendez la fin de la lecture avant d’utiliser le classeur téléchargé. Les données
sont lues dans Power BI et le classeur est produit dans le navigateur.

Un statut **Configuré** signifie qu’une configuration est détectée ; il ne garantit pas à lui seul
qu’un appel externe aboutira. Si un export échoue ou est interrompu, relancez-le. Si le problème
persiste, demandez à l’administrateur de vérifier l’accès Power BI.

**Sources de référence :** [page Sources de données](<../src/app/(app)/donnees/page.tsx>),
[exports Power BI](../src/modules/donnees/ui/powerbi-table-export.tsx),
[libellés français](../src/i18n/messages/fr/shell.json).

## 11. Gestion des accès

Cette page est accessible uniquement aux administrateurs.

### Donner ou modifier un accès

1. Ouvrez **Gestion des accès**.
2. Dans **Donner un accès**, saisissez l’adresse e-mail professionnelle.
3. Le nom est facultatif. Choisissez le rôle **Lecteur**, **Éditeur** ou **Administrateur**.
4. Choisissez **Donner l’accès**.
5. Pour modifier un rôle existant, utilisez le sélecteur de rôle de la personne concernée.

### Révoquer un accès

1. Dans la liste des personnes, choisissez **Révoquer** sur la ligne voulue.
2. Vérifiez l’adresse indiquée dans la confirmation.
3. Choisissez **Révoquer** pour confirmer, ou **Garder l’accès** pour annuler.

Un administrateur ne peut pas modifier ou révoquer son propre accès depuis cette page. Les
administrateurs définis par la configuration `ADMIN_EMAILS` sont verrouillés et ne se modifient pas
ici. Si le rôle d’une personne est défini par cette configuration, demandez à l’équipe technique.

**Sources de référence :** [page Accès](<../src/app/(app)/acces/page.tsx>),
[gestion des accès](../src/modules/admin/ui/access-manager.tsx),
[libellés français](../src/i18n/messages/fr/access.json).

## 12. Prédiction du délai de règlement

La page active présente un calcul rapide de délais par client et catégorie. Elle est distincte du
traitement durable de prédiction décrit dans certaines parties techniques du dépôt.

### Lancer et lire un calcul

1. Ouvrez **Prédiction du délai de règlement**.
2. La date d’arrêté est calculée automatiquement à partir de la dernière facture ou du dernier
   paiement réel dans Fact_Revenue ; aucune date n’est à saisir.
3. Si votre rôle le permet, choisissez **Calculer les délais**.
4. Examinez les indicateurs et le tableau **Résultats par client et catégorie**.
5. Lisez, pour chaque ligne, le délai estimé, la fourchette P25–P75, la méthode utilisée, le nombre
   de paiements historiques et, lorsqu’il existe, le motif du repli.
6. Choisissez **Exporter le tableau en Excel** pour télécharger le rapport.

Les estimations sont explicitement marquées **Estimations non publiées**. Ce parcours n’enregistre
ni ne publie de prédictions. Une page en lecture seule permet de consulter l’écran, mais pas de
lancer le calcul.

Si le calcul échoue, réessayez plus tard. Une absence de données ou de prévision publiée peut rendre
le rapport indisponible ; vérifiez l’actualisation Fact_Revenue et la publication de la Base de
facturation, ou demandez à un éditeur de vérifier ces sources.

**Sources de référence :** [page Prédiction](<../src/app/(app)/prediction/page.tsx>),
[workspace de calcul rapide](../src/modules/payment-prediction/ui/calculation-workspace.tsx),
[libellés français](../src/i18n/messages/fr/prediction.json).

## 13. Erreurs fréquentes et solutions vérifiées

| Situation | Action recommandée |
|---|---|
| Connexion refusée ou interrompue | Réessayez avec le compte Microsoft professionnel. Si l’accès applicatif est refusé, demandez un rôle à un administrateur. |
| Bandeau « lecture seule » ou action désactivée | Demandez le rôle Éditeur à un administrateur si votre fonction nécessite la saisie ou la publication. |
| Import MRR/base de facturation illisible | Vérifiez le format accepté par le parcours, sélectionnez le bon classeur et réessayez. Pour l’import de la Base de facturation, seuls `.xlsx` et `.xlsm` jusqu’à 30 Mo sont annoncés. |
| Validation MRR bloquée | Consultez **Historique et contrôles** et traitez les contrôles bloquants avant de relancer la validation. |
| Génération de facturation bloquée | Retournez à **Vérification**, corrigez les anomalies bloquantes et vérifiez les compléments et le réglage de complétude. |
| Écriture de cut-off non générable | Enregistrez d’abord le brouillon, corrigez les contrôles bloquants et l’équilibre, puis relancez le contrôle Pennylane. |
| Pennylane indique lecture seule ou simulation | Aucune écriture réelle ne doit être attendue. Contactez l’administrateur ; ne tentez pas de contourner ce mode. |
| Synchronisation des retards en conflit | Actualisez la liste, vérifiez que la facture est toujours échue, puis refaites la saisie et la validation. |
| Date attendue signalée comme ancienne | Vérifiez la date avec l’équipe de recouvrement et corrigez-la avant validation si nécessaire. |
| Export Power BI en erreur ou interrompu | Relancez l’export. S’il échoue de nouveau, demandez la vérification des accès et de la configuration Power BI. |
| Calcul de délai indisponible | Vérifiez que Fact_Revenue est à jour et que les prévisions de facturation nécessaires sont publiées ; réessayez ou contactez un éditeur. |

Les noms précis des erreurs externes et la résolution de problèmes liés à un compte ou à des données
réelles dépendent de l’environnement ; ils ne sont pas vérifiables dans ce dépôt.

## 14. Bonnes pratiques

- Vérifiez le mois de clôture et le scénario avant de modifier, exporter ou publier des données.
- Distinguez toujours un **export Excel** d’un enregistrement ou d’une **publication**.
- Examinez les contrôles et les messages avant de confirmer une action comptable ou irréversible.
- En cas de conflit, rechargez les données avant de recommencer afin de ne pas écraser la saisie
  d’une autre personne.
- Ne transmettez jamais de mot de passe, jeton, clé API ou donnée client dans une demande de support.
- Pour signaler un incident, indiquez le module, le mois concerné, l’action effectuée et le message
  affiché, sans joindre de données confidentielles.

## 15. Éléments à confirmer et captures

Les éléments suivants n’ont pas pu être confirmés par observation de l’application :

- URL de production, configuration du compte Microsoft et parcours de connexion effectif ;
- apparence exacte des écrans et comportement des boutons dans un environnement connecté ;
- présence et volume des données de production, droits effectifs Power BI/Pennylane et résultats
  d’opérations réelles ;
- disponibilité de chaque action selon les rôles attribués dans l’environnement déployé ;
- vocabulaire métier attendu pour certains indicateurs et validations comptables.

Aucune capture n’est incluse : aucun écran réel n’a été accessible lors de cette analyse. Le dossier
`images/` n’est donc pas créé et aucune illustration fictive n’est utilisée. Des captures pourront
être ajoutées après une recette visuelle authentifiée, avec anonymisation des données personnelles.

## 16. Sources examinées

Sources d’interface et de parcours consultées pour ce guide :

- Navigation et session : [registre des modules](../src/modules/registry.ts),
  [barre latérale](../src/components/shell/app-sidebar.tsx),
  [barre supérieure](../src/components/shell/topbar.tsx),
  [menu du compte](../src/components/shell/account-menu.tsx),
  [page de connexion](<../src/app/(auth)/login/page.tsx>),
  [layout authentifié](<../src/app/(app)/layout.tsx>).
- Pages et espaces de travail : pages MRR, facturation, cut-off, retards, clients, données, accès
  et prédiction, ainsi que leurs composants principaux listés dans chaque section.
- Libellés français : fichiers `src/i18n/messages/fr/{shell,mrr,billing,cutoff,overdue,clients,prediction,access}.json`.
- Référence fonctionnelle existante :
  [Analyse fonctionnelle et métier](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md).

## 17. Vue d'ensemble des modules et prérequis

Ce tableau rapproche les capacités décrites dans le guide des rôles et dépendances observés dans
le code. La disponibilité réelle dépend toujours de l'environnement, des droits attribués et des
connexions externes.

| Module | Lecteur | Éditeur | Prérequis principal |
|---|---|---|---|
| Prévision de revenus (MRR) | Consulter les versions et résultats. | Créer, modifier, contrôler et valider un brouillon. | Base de données ; Fact_Revenue selon la source choisie. |
| Base de facturation | Charger une source, examiner et exporter les résultats disponibles. | Compléter, modifier et publier les prévisions. | Source MRR ou classeur ; référentiel clients ; publication dépendante de Neon/Power BI. |
| Écritures de cut-off | Consulter les brouillons et résultats ; les exports disponibles dépendent des droits et contrôles. | Préparer, enregistrer et soumettre les opérations autorisées. | Données de clôture ; Pennylane, Neon ou Power BI selon le parcours. |
| Factures en retard | Consulter les factures, filtres et historiques. | Synchroniser, modifier les dates attendues et valider. | Pennylane et stockage Neon ; Power BI pour la lecture aval. |
| Base clients | Consulter les fiches et lignes. | Construire/importer la base et modifier les fiches ou lignes. | Fact_Revenue, MRR et, selon les champs, Pennylane. |
| Sources de données | Consulter les statuts et utiliser les exports proposés. | Actualiser Fact_Revenue lorsque l'action est autorisée. | Connexions Microsoft, Power BI et Pennylane correctement configurées. |
| Gestion des accès | Pas d'accès à la page. | Pas d'accès à la page. | Administrateur uniquement ; les accès verrouillés par configuration sont gérés par l'équipe technique. |
| Prédiction rapide | Consulter un résultat disponible ; le calcul est réservé à l'éditeur. | Lancer le calcul rapide et exporter son rapport. | Fact_Revenue, prévision de facturation publiée et historique de paiements qualifié. |
| Jobs prédictifs durables | Non présentés comme une fonction utilisateur disponible. | Fonction gardée, désactivée par défaut et dépendante d'une configuration technique. | PostgreSQL partagé, worker et configuration approuvée. |

### Dépendances entre les parcours

1. **Sources de données** peut actualiser l'instantané Fact_Revenue, utilisé notamment par MRR,
   la base clients, la facturation et le calcul rapide des délais.
2. **MRR** peut fournir la source de la Base de facturation ; la version doit être validée avant
   d'être consommée par ce parcours.
3. **Base de facturation** peut produire un classeur local ou publier une prévision. L'export seul
   ne rend pas les prévisions disponibles aux consommateurs en base.
4. **Cut-off** utilise les données de clôture et des sources externes selon le type d'écriture.
   Une configuration détectée ne signifie pas qu'une écriture réelle a été envoyée.
5. **Factures en retard** synchronise les factures Pennylane ; les dates validées sont disponibles
   pour la lecture Power BI.
6. **Prédiction rapide** lit Fact_Revenue et la prévision publiée. Elle ne publie pas ses estimations.

## 18. Repères métier pour lire les résultats

Ces repères résument les règles de calcul documentées dans le code. Ils aident à interpréter les
écrans, mais ne remplacent ni les procédures comptables internes ni la validation des responsables
métier.

### 18.1 Mouvements MRR

Les mouvements sont regroupés par code projet normalisé et scénario :

| Libellé | Sens général |
|---|---|
| **New** | MRR classé comme nouveau selon la période d'apparition du code. |
| **Reactivation** | Un code sans MRR redevient actif après sa période initiale. |
| **Upsell** | Hausse du MRR d'un code déjà actif. |
| **Downsell** | Baisse du MRR d'un code qui reste actif. |
| **Churn** | Le MRR d'un code actif devient nul. |
| **Carry-over** | MRR actif repris à l'ouverture ou inchangé, sans nouveau mouvement. |
| **No MRR** | Aucun MRR courant ou précédent pour le code. |

Le pont mensuel rapproche l'ouverture, les mouvements significatifs et la clôture. Les reclassements
internes de lignes ne doivent pas être interprétés automatiquement comme une acquisition ou une
perte réelle de revenu.

### 18.2 Facturation prévisionnelle et délais

La facturation prévisionnelle dépend des scénarios, de la date de clôture, de la périodicité et des
informations de la ligne. Le mode de délai peut provenir du client, d'un modèle ou d'une valeur
globale. Un classeur généré est une sortie locale ; seule l'action de publication rend les lignes
actives dans la base.

### 18.3 PCA, FAE et AAE

- **PCA** : pour une prestation répartie dans le temps, le calcul du code répartit le montant HT
  selon les jours écoulés à la clôture ; le reliquat correspond au montant restant en bilan.
- **FAE** : le code calcule TVA et TTC à partir du montant HT et d'un taux disponible. Une date de
  facturation anticipée postérieure à la clôture est éligible selon la règle documentée.
- **AAE** : le code calcule également TVA et TTC ; il ne crée pas de taux de TVA lorsqu'il manque.

Les montants et comptes doivent être vérifiés avant export ou publication. Les traitements et
seuils techniques ne constituent pas une approbation comptable.

### 18.4 Factures en retard

La date attendue est calculée à partir de l'échéance et d'un nombre de jours. La règle technique de
repli est de 60 jours ; l'interface propose aussi des décalages de 30, 60 ou 90 jours et un délai
personnalisé borné. Les tranches d'ancienneté affichées suivent les seuils décrits dans la
documentation technique. Vérifiez la date avec l'équipe de recouvrement avant validation.

### 18.5 Prédiction rapide

Le calcul s'appuie sur les paiements historiques qualifiés jusqu'à la date d'arrêté et peut router
le résultat vers une méthode client, catégorie ou globale ; un calcul Cox peut être utilisé sous
certaines conditions. Le tableau peut afficher une médiane, un intervalle P25–P75, la méthode et
le nombre d'observations. Ces valeurs restent des **estimations non publiées**, et non une date
de paiement garantie.

## 19. États, publications et opérations sensibles

| Parcours | État ou opération | À retenir |
|---|---|---|
| MRR | Brouillon, validée, archivée | Le brouillon est modifiable. Une version validée est figée ; créez une nouvelle version pour la faire évoluer. |
| Base de facturation | Export ou publication | L'export télécharge un classeur. La publication remplace le jeu actif du même mois/scénario selon les règles de l'application. |
| Cut-off | Brouillon, export, simulation ou écriture | Un export n'est pas une écriture Pennylane. Une simulation ne crée pas d'écriture réelle. Vérifiez les contrôles, l'équilibre et l'aperçu. |
| Retards | À traiter ou traité | Actualisez les données si une facture a été soldée ou modifiée. Une modification de date doit être validée avant d'être considérée comme enregistrée. |
| Base clients | Modification ou fusion | Une fusion de fiches est irréversible : vérifiez la fiche conservée et le récapitulatif avant confirmation. |
| Sources | Configuré ou indisponible | « Configuré » indique une configuration détectée, pas la réussite garantie d'un appel externe. |
| Prédiction | Estimation rapide | Le rapport n'est pas publié. Le workspace durable est gardé et désactivé par défaut ; ne le considérez pas comme un parcours disponible. |

Si une action signale une révision obsolète ou un conflit, rechargez les données, comparez les
changements visibles, puis recommencez seulement après avoir vérifié que votre saisie n'écrasera
pas celle d'une autre personne.

## 20. Liste de contrôle avant les opérations importantes

- **MRR :** confirmer la version, le scénario et le mois de clôture ; traiter les contrôles bloquants ;
  distinguer l'export de la validation.
- **Facturation :** confirmer la source, la clôture, les scénarios, les compléments et le mode strict ;
  examiner le total et choisir explicitement entre téléchargement et publication.
- **Cut-off :** confirmer la période, le type d'écriture, les contrôles et l'équilibre ; examiner
  l'aperçu ; ne pas assimiler la simulation à une écriture réelle.
- **Retards :** vérifier que la facture est toujours impayée, que la date est plausible et que la
  validation a abouti ; actualiser la liste en cas de conflit.
- **Base clients :** vérifier le rôle du client (final ou facturé), le code et la ligne de facturation ;
  contrôler une fusion avant de la confirmer.
- **Sources :** vérifier la période et le statut du dernier instantané ; si une intégration échoue,
  demander une vérification à l'administrateur.
- **Prédiction :** confirmer que Fact_Revenue et la prévision publiée sont à jour ; communiquer le
  résultat comme estimation non publiée, avec sa méthode et son intervalle.

Pour demander de l'aide, indiquez le module, la période, l'action et le message affiché. N'envoyez
pas de mot de passe, jeton, clé API ni donnée client confidentielle.

## 21. Documentation complémentaire

Le guide utilisateur synthétise les informations utiles aux parcours métier. Les documents suivants
contiennent le détail technique et les sources de vérification :

- [Audit général et cartographie](./documentation_technique/01_Audit_General_Projet.md)
- [Présentation générale](./documentation_technique/01_Presentation_Generale.md)
- [Architecture logicielle](./documentation_technique/02_Architecture_Software.md)
- [Analyse fonctionnelle et métier](./documentation_technique/03_Analyse_Fonctionnelle_Metier.md)
- [Spécifications fonctionnelles et techniques](./documentation_technique/03_Specifications_Fonctionnelles_Techniques.md)
- [Algorithmes et traitements](./documentation_technique/04_Algorithmes_Traitements.md)
- [Modèle de données](./documentation_technique/05_Modele_Donnees.md)
- [Installation et configuration](./documentation_technique/06_Installation_Configuration.md)
- [API et intégrations](./documentation_technique/07_API_Integrations.md)
- [Sécurité et maintenance](./documentation_technique/08_Securite_Maintenance.md)
- [Tests et validation](./documentation_technique/09_Tests_Validation.md)
- [Rapport d'audit documentaire](./documentation_technique/10_Rapport_Audit_Documentation.md)
- [Rapport de cohérence des diagrammes](./rapport_coherence/09_Rapport_Coherence.md)
- [Documentation technique consolidée](./Documentation_Technique_Finale.md)
- [Guide utilisateur source](./guide_utilisateur/Guide_Utilisateur_Complet.md)

## Historique du document

| Version | Date | Modifications |
|---|---|---|
| 1.0 | 7 décembre 2026 | Création du guide à partir des pages, composants et libellés français présents dans le code. Parcours non vérifiés dans une interface en fonctionnement ; captures non disponibles. |
| 1.1 | 7 décembre 2026 | Consolidation des parcours avec l'analyse métier, les rôles, les dépendances, les règles de calcul et les limites documentées dans le dossier. |
