# Opencell — Gestion financière et facturation

Application Python / Streamlit pour gérer le MRR, préparer la facturation prévisionnelle, traiter les écritures de clôture et suivre les factures en retard. Le dépôt contient également les travaux Data Science sur les délais de règlement.

**Documentation vérifiée sur le code présent le 15 octobre 2026.** La présence d'un connecteur ne garantit pas sa disponibilité dans l'environnement de l'entreprise : les accès, les données et la recette métier restent nécessaires.

## Sommaire

- [Périmètre fonctionnel](#périmètre-fonctionnel)
- [Installation et démarrage](#installation-et-démarrage)
- [Configuration](#configuration)
- [Guide des modules](#guide-des-modules)
- [Architecture et circulation des données](#architecture-et-circulation-des-données)
- [Stockage et sauvegardes](#stockage-et-sauvegardes)
- [Qualité et tests](#qualité-et-tests)
- [Déploiement](#déploiement)
- [Dépannage](#dépannage)
- [Contribution et publication](#contribution-et-publication)
- [Glossaire](#glossaire)

## Périmètre fonctionnel

| Module | Fonctions principales | État dans cette version |
| --- | --- | --- |
| Créer / gérer mon MRR | Import, saisie, mouvements, Professional Services, brouillons, résumés et exports | Interface disponible |
| Base de facturation | Contrôles, calcul de facturation prévisionnelle, récapitulatif et exports Excel | Interface disponible |
| Écritures de cut-off | Préparation des PCA, FAE et autres types de clôture ; intégration Pennylane | Interface disponible ; opérations distantes soumises à configuration |
| Factures en retard | Extraction, ajustement des dates attendues, historique et publication vers la source Power BI | Interface disponible ; publication soumise aux accès Microsoft |
| Prédiction du délai de règlement | Sources d'analyse de survie et de validation temporelle | **Page applicative encore en préparation** dans le registre des modules |

Les scénarios créés dans le module MRR sont **BC — Board - Forecast** et **SF — Sales - Funnel**. Les lecteurs historiques reconnaissent aussi d'autres présentations de classeurs. Il ne faut pas supposer que tous les imports possèdent exactement deux scénarios : vérifier ceux détectés avant de générer les sorties.

## Installation et démarrage

### Prérequis

- Python **3.13**, environnement recommandé pour cette copie ;
- droits d'écriture sur les répertoires de données de l'application ;
- navigateur récent ;
- accès réseau uniquement pour installer les dépendances et utiliser les connecteurs externes ;
- fichiers métier autorisés pour les imports et les essais.

SQLite est fourni avec Python : aucun serveur de base de données n'est nécessaire pour un usage local.

### Installation sous Windows

Exécuter les commandes suivantes dans PowerShell, depuis la racine du dépôt :

```powershell
cd C:\Projet_Analyse_Survie\projet_opencell_github
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m streamlit run app.py
```

Ouvrir **http://127.0.0.1:8501**. Pour arrêter l'application, utiliser `Ctrl+C` dans le terminal.

Les chemins ci-dessus correspondent au poste de préparation. Après clonage dans un autre dossier, adapter uniquement la commande `cd`. L'activation de l'environnement virtuel est facultative lorsque son interpréteur est appelé explicitement.

### Profils de dépendances

| Fichier | Périmètre |
| --- | --- |
| `requirements.txt` | Application, connecteurs, Excel (`.xlsx`, `.xlsm`, `.xls`) et Parquet |
| `requirements-dev.txt` | Application et pytest |
| `analyses/requirements.txt` | Application, statistiques, survie, graphiques et JupyterLab |
| `packaging/requirements-build.txt` | PyInstaller, à installer en complément de l'application |

Pour les analyses, créer de préférence un environnement séparé puis installer depuis la racine :

```powershell
python -m venv .venv-ds
.\.venv-ds\Scripts\python.exe -m pip install -r analyses/requirements.txt
.\.venv-ds\Scripts\python.exe -m pip check
.\.venv-ds\Scripts\python.exe -m jupyterlab
```

Ne pas utiliser `--no-deps` pour contourner une incompatibilité. Si une bibliothèque native ne dispose pas d'une distribution compatible avec Python et le système utilisés, résoudre ce point avant d'exécuter les modèles. La résolution locale de `scikit-survival==0.28.0` demande notamment `ecos` sous forme de sources sur Windows/Python 3.13 ; des outils de compilation C/C++ peuvent être nécessaires. Les fichiers de dépendances ne constituent pas un verrou complet de toutes les dépendances transitives.

### Premier contrôle

1. Vérifier l'affichage du menu et des modules.
2. Importer un petit fichier de test autorisé ou créer un MRR dans l'interface.
3. Vérifier les scénarios, les montants et les messages de validation.
4. Enregistrer un brouillon, le recharger et contrôler les valeurs.
5. Tester un export local avant toute opération distante.

Les exports de facturation standards disposent de leur propre mise en forme dans le code. Ils ne nécessitent pas un fichier `Revenue.xlsx` local comme modèle graphique. Ce nom peut néanmoins désigner une **source métier Power BI**, ce qui constitue un usage distinct.

## Configuration

### Paramètres privés

Le fichier `.env.example` décrit les paramètres attendus. Créer un `.env` local uniquement si nécessaire, sans écraser une configuration existante :

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Renseigner les valeurs fournies par l'administrateur. Les identifiants de workspace et de modèle présents dans un exemple doivent être vérifiés pour l'environnement cible ; ce ne sont pas des valeurs universelles. Ne jamais committer `.env` ou un jeton.

### Principales variables

| Variable | Usage |
| --- | --- |
| `TENANT_ID` | Annuaire Microsoft de l'entreprise |
| `CLIENT_ID` | Identifiant de l'application Microsoft utilisée par les connecteurs |
| `CLIENT_SECRET` | Secret de cette application ; stockage privé obligatoire |
| `POWERBI_SCOPE` | Portée d'authentification du connecteur Power BI |
| `POWERBI_WORKSPACE_ID` | Workspace cible |
| `POWERBI_DATASET_ID` | Modèle sémantique cible ; requis explicitement par la publication des retards |
| `PENNYLANE_API_TOKEN` | Jeton Pennylane |
| `PENNYLANE_COMPANY_ID` | Dossier/société Pennylane ; également utilisé pour contextualiser les retards |
| `PENNYLANE_BASE_URL` | Adresse API utilisée par le connecteur |
| `PENNYLANE_ENV` | Environnement déclaré pour le connecteur |
| `PENNYLANE_READ_ONLY` | Protection de lecture seule |
| `PENNYLANE_DRY_RUN` | Simulation des opérations lorsque prise en charge par le parcours |
| `OVERDUE_SHAREPOINT_SOURCE_URL` | Source du classeur de retards ; nécessaire si la découverte automatique est absente ou ambiguë |
| `OVERDUE_SHAREPOINT_SHEET` | Feuille source ; valeur par défaut : `overdue_invoices` |
| `OVERDUE_POWERBI_VERIFY_TABLE` | Table interrogée pour la vérification ; valeur par défaut : `Fact_Revenue` |
| `OPENCELL_USER_DATA_DIR` | Répertoire des données utilisateur pour les composants utilisant le résolveur commun |
| `OPENCELL_MRR_DIR` | Répertoire des ressources métier MRR |
| `OPENCELL_REFERENTIEL` | Chemin explicite du référentiel de facturation |
| `OPENCELL_PCA_CACHE_DIR` | Emplacement facultatif du cache de lecture PCA |

Pour les variables de chemins, les définir dans l'environnement du processus avant de démarrer l'application :

```powershell
$env:OPENCELL_USER_DATA_DIR = 'C:\OpencellData'
$env:OPENCELL_MRR_DIR = 'C:\OpencellData\data'
$env:OPENCELL_REFERENTIEL = 'C:\OpencellData\referentiel_forecast.xlsx'
```

Tous les composants ne lisent pas les paramètres de la même manière. En particulier, `OPENCELL_USER_DATA_DIR` ne déplace pas à lui seul les bases MRR/PS décrites plus bas.

### Accès externes

- **Pennylane** : vérifier le dossier, le périmètre du jeton et les protections de lecture/simulation avant d'autoriser une publication.
- **Power BI** : les droits sur le workspace et le modèle doivent correspondre aux opérations utilisées.
- **SharePoint / Microsoft Graph** : la mise à jour du classeur source nécessite des droits distincts de la simple lecture Power BI. Des droits Power BI seuls ne suffisent pas.

Les autorisations exactes et leur consentement doivent être définis avec l'administrateur de l'entreprise. Aucun accès effectif aux services distants n'est certifié par ce README.

## Guide des modules

### 1. Créer / gérer mon MRR

**Entrées :** création assistée, classeur Excel compatible ou brouillon enregistré.

Le module permet de consulter les mouvements par client, d'ajouter, de modifier ou de supprimer un mouvement, puis de comparer les résultats avant et après application. Les contrôles portent notamment sur les identités, les périodes, les montants et les codes projet.

- Mouvements récurrents : New, Upsell, Downsell et Churn.
- Codes des projets récurrents : préfixe `SU` dans les formulaires concernés.
- Scénarios de création : BC et SF.
- Les listes de projets et de produits sont contextualisées selon les choix du formulaire.
- Un aperçu et des contrôles permettent de vérifier les changements avant validation.
- L'enregistrement explicite comme brouillon constitue le point de conservation dans l'historique utilisateur.

**Professional Services :** les prestations ponctuelles sont gérées séparément des mouvements MRR. Les formulaires utilisent des codes projet `PS`. Les imports compatibles alimentent cette section, qui propose consultation, modification, historique et détail par scénario/mois. Une prestation ponctuelle ne doit pas être assimilée artificiellement à un mouvement récurrent.

Les résumés permettent de consulter les composantes MRR et PS ainsi que les revenus annuels consolidés. Les filtres d'affichage et le périmètre des totaux doivent être lus avec leurs libellés : filtrer une grille ne réduit pas nécessairement les totaux consolidés.

**Sorties :** brouillons, classeurs MRR/PS, résumés et transfert en mémoire vers la Base de facturation.

### 2. Base de facturation

1. Importer un classeur MRR compatible ou sélectionner le MRR validé transmis par le module de création.
2. Contrôler les scénarios détectés et les éventuels points à compléter.
3. Choisir la clôture et renseigner les paramètres de facturation.
4. Compléter le référentiel si nécessaire.
5. Générer la base, examiner les diagnostics puis exporter.

Le transfert **« Utiliser dans Base de facturation »** comprend les PS préparés lorsque leurs identités et scénarios permettent leur intégration. Après une modification du MRR ou des PS, refaire le transfert et la génération pour éviter l'utilisation d'un résultat précédent.

Le référentiel apporte notamment les correspondances client, la TVA, les délais et les règles de facturation. Le mode HT permet certains résultats incomplets avec avertissements ; le mode strict applique des contrôles plus exigeants. Un export techniquement valide ne suffit pas à garantir la qualité métier.

La facturation récurrente tient compte de la fréquence et de l'ancrage. Les PS suivent leur traitement de prestations ponctuelles. Les périodes générées dépendent de la clôture et de l'horizon des données.

**Sorties :** classeurs de facturation par scénario ou consolidés, vues filtrées et diagnostics. Les noms de scénarios doivent rester cohérents avec le fichier source et le transfert ; BC/SF ne doivent pas être remplacés arbitrairement par les anciens libellés.

### 3. Écritures de cut-off

Le module utilise un mois de clôture et une date de fin de mois valide. Le parcours distingue extraction, saisie/ajustement, validation, génération et éventuelle publication.

**PCA — Produits constatés d'avance**

- Extraction des factures clients Pennylane et de leurs lignes.
- Identification des périodes de prestation, notamment à partir des libellés de ligne.
- Exclusion des prestations mensuelles dans le parcours PCA concerné.
- Calcul de la part reportée selon la clôture et les dates de prestation.
- Signalement des lignes inexploitables et des motifs de quarantaine.
- Récupération du code analytique associé à la catégorie métier, distinct de la famille `Destination P&L`.

Une facture émise avant le mois sélectionné peut encore porter une prestation future. Un filtrage au seul numéro de facture du mois ne constitue donc pas à lui seul une règle métier suffisante pour identifier les PCA.

**FAE — Factures à établir**

Le parcours d'extraction repose sur les lignes comptables `Ledger Entry Lines`. Les critères métier prévus portent sur le journal `SIT`, les comptes `44587` ou `706`, un débit nul et une date de fin de mois. Les contrôles de disponibilité doivent distinguer une absence de données d'une lecture technique incomplète.

Les modes de travail permettent de consulter la clôture ou de préparer le mois suivant à partir d'un état précédent. L'import et l'extraction alimentent la grille de saisie ; les modifications doivent être validées avant génération.

**Publication :** préparer ou actualiser un chargement n'est pas équivalent à envoyer des écritures. Examiner l'aperçu, les comptes, les montants, les catégories, l'équilibre débit/crédit et le contexte de clôture avant l'action explicite de publication. Conserver les contrôles contre les doublons et la réimportation d'écritures déjà présentes.

Les autres types proposés dans l'interface doivent faire l'objet de leur propre recette métier ; la disponibilité d'un formulaire ne démontre pas celle d'une intégration distante complète.

### 4. Factures en retard

Le module extrait les factures échues non réglées et permet de gérer les prévisions de règlement sans répéter systématiquement le traitement des lignes déjà enregistrées.

Les données comprennent notamment les identifiants de facture et de ligne, les montants HT/TTC, les dates de facture et d'échéance, le client facturé et la date de paiement attendue.

Le parcours propose des ajustements de date, notamment les règles basées sur l'échéance avec décalage de 30, 60 ou 90 jours, ainsi que la saisie manuelle. Vérifier la règle affichée avant de l'appliquer à l'ensemble des lignes, puis enregistrer les résultats. L'historique local permet leur réutilisation lors des extractions suivantes.

**Publication vers Power BI :** le connecteur cloud met à jour le **classeur source SharePoint** et sa feuille `overdue_invoices`, utilisés par la requête `Overdue_invoices_XLS`. Il ne s'agit pas d'un `UPDATE` SQL direct de la table du modèle sémantique.

Le traitement compare les lignes, prépare les ajouts ou modifications de dates attendues, et évite les mises à jour inutiles. La publication et l'actualisation du modèle constituent des étapes distinctes à contrôler. Si le fichier distant a changé depuis l'aperçu, refaire la comparaison plutôt que forcer l'écrasement.

Cette fonctionnalité ne modifie pas l'échéance contractuelle dans Pennylane. Une sortie locale existe également dans le code ; ne pas confondre sa création avec la publication effective sur SharePoint.

### 5. Data Science et prédiction

Les sources sont regroupées notamment dans `analyses/` et `src/`. Elles couvrent l'exploration, la préparation, Kaplan-Meier, les modèles de survie et la validation temporelle.

Les principes à respecter sont :

- une observation par facture après préparation ;
- événement de paiement observé ou censure à droite à une date de coupure explicite ;
- variables explicatives disponibles au moment de la prédiction ;
- absence de fuite depuis les paiements futurs ;
- comparaison temporelle à une baseline, notamment la médiane client ;
- conservation des limites de données et de performance dans les conclusions.

L'objectif fonctionnel est de sélectionner une clôture et d'estimer les règlements des factures concernées. **Cet objectif n'est pas encore un parcours de prédiction opérationnel dans la page actuelle**, qui appelle l'écran de module en préparation. Les dates attendues calculées dans la Base de facturation à partir du référentiel ou de l'historique ne doivent pas être présentées comme des prédictions d'un modèle de survie validé.

Les dépendances d'analyse sont séparées dans `analyses/requirements.txt`. Prévoir un environnement distinct et vérifier leur compatibilité avant installation. Les données, modèles entraînés et résultats ne doivent pas être publiés par défaut avec les sources.

## Architecture et circulation des données

```text
app.py                         Point d'entrée Streamlit
opencell/
  ui/                          Pages, formulaires, navigation et état de session
  billing/                     Lecture MRR, calcul et règles de facturation
    mrr_input/                 Gestion MRR/PS, validation et persistance
  cutoff/                      Règles et traitements de clôture
  integrations/                Retards, historique et publication Microsoft
    pennylane/                 Extraction et publication Pennylane
  export/                      Validation et exports Excel
  assets/                      Identité visuelle
src/                           Sources complémentaires
analyses/                      Code, tests et notebooks Data Science
static/                        Ressources servies localement
.streamlit/config.toml         Configuration Streamlit
packaging/                     Construction de l'exécutable Windows
tests/                        Tests applicatifs
MRR/, data/                    Ressources et données locales à protéger
requirements.txt               Dépendances d'exécution de l'application
requirements-dev.txt           Dépendances de test
```

```text
Excel / saisie / brouillon → Gestion MRR + PS → Base de facturation → Excel
Pennylane → Extraction cut-off → Grille → Validation → Écritures / publication
Pennylane → Factures en retard ↔ Historique local
                              → Source SharePoint → Actualisation Power BI
Données historiques → Analyses Data Science → Validation avant intégration
```

Les pages partagent un état de session Streamlit. Cet état en mémoire n'est ni un brouillon persistant ni une sauvegarde. Un redémarrage ou une réinitialisation de session peut supprimer les résultats non enregistrés.

## Stockage et sauvegardes

| Donnée | Emplacement utilisé par défaut dans le code |
| --- | --- |
| Brouillons MRR | `~/AppData/Local/Opencell/mrr_input.sqlite3` |
| Professional Services | `~/AppData/Local/Opencell/professional_services.sqlite3` |
| Données utilisateur communes | `~/Documents/Opencell_MRR`, ou `OPENCELL_USER_DATA_DIR` |
| Historique des dates attendues | `overdue/payment_dates.sqlite3` sous les données utilisateur communes |
| Référentiel | `OPENCELL_REFERENTIEL`, puis recherche dans les emplacements utilisateur et MRR |

`~` désigne le dossier personnel du compte exécutant l'application. Sur un serveur, ce compte peut être un compte de service différent de l'utilisateur du navigateur.

Sauvegarder les bases et les fichiers métier, tester leur restauration et définir une politique de rétention. Utiliser les mécanismes de sauvegarde SQLite prévus par les dépôts lorsque disponibles ; éviter une copie incohérente d'une base en cours d'écriture. Ne pas placer une base active sur un partage réseau sans validation technique.

La suppression d'un brouillon ou d'un historique est une action métier distincte de la fermeture de session. Vérifier les sauvegardes avant les opérations de maintenance.

## Qualité et tests

### Installation des outils de test

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
```

### Contrôles locaux

```powershell
.\.venv\Scripts\python.exe -m compileall -q opencell src
.\.venv\Scripts\python.exe -m pytest tests -q
```

Certains tests historiques nécessitent des classeurs privés, des dépendances supplémentaires ou un contexte d'exécution particulier. Lire le bilan complet, y compris les tests ignorés : un test ignoré ne valide pas un parcours réel.

Pour reproduire le contrôle ciblé du transfert MRR/PS et des exports :

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_mrr_input_billing_adapter.py tests/test_ps_consolidation.py tests/test_billing_template_resolution.py -k "not summary_ui" -q
```

Le fichier `verification.json` décrit les contrôles du 15 octobre 2026 : **881 tests réussis, 107 sous-tests réussis, 14 tests ignorés et aucun échec** ; démarrage HTTP (200, santé `ok`) et navigation sur les cinq pages Streamlit sans configuration privée. Les 22 avertissements concernent notamment pandas/NumPy et les extensions de mise en forme Excel non prises en charge par openpyxl ; ils ne sont pas masqués. Les appels d’écriture Pennylane/SharePoint et la construction complète de l’exécutable ne font pas partie de cette validation. Les tests nécessitant des classeurs métier non livrés sont signalés comme ignorés.

Avant publication, exécuter :

```powershell
python tools/check_release.py
```

Ce contrôle refuse notamment les fichiers de données, configurations privées, modèles entraînés, caches et sorties de notebooks dans le dossier de livraison. Il ne remplace pas une analyse exhaustive de secrets. Le workflow `.github/workflows/checks.yml` exécute ce contrôle et les tests applicatifs sous Windows/Python 3.13.

Avant une livraison, vérifier au minimum : import représentatif, édition, sauvegarde/rechargement, transfert MRR et PS, cohérence BC/SF, export, extraction de test et validation des écritures. Les scénarios d'écriture distante doivent être testés dans un environnement autorisé.

## Déploiement

### Usage local

Le lancement Streamlit est le parcours de référence. La configuration actuelle écoute sur `127.0.0.1`. Les fichiers métier peuvent être importés par l'interface ; les environnements virtuels et les données utilisateur ne doivent pas être inclus dans un livrable de sources.

### Exécutable Windows

Une recette PyInstaller existe :

```powershell
powershell -ExecutionPolicy Bypass -File packaging\build_exe.ps1
```

**Recette assainie :** aucun classeur client ni `Revenue.xlsx` n’est embarqué. Seul le modèle de référentiel vérifié, composé d’en-têtes sans aucune ligne client, est inclus. Le démarrage Streamlit a été testé ; la construction complète de l’exécutable reste à valider séparément.

### Hébergement partagé

Avant de rendre l'application accessible à plusieurs utilisateurs, prévoir : authentification, droits d'accès, HTTPS, stockage persistant, sauvegardes, gestion des secrets, isolation des dossiers et validation des modifications concurrentes. Ne pas exposer simplement le port Streamlit sans dispositif d'accès adapté.

SQLite peut convenir à un usage local ou à une charge d'écriture limitée. Une migration vers PostgreSQL pour un usage partagé nécessite d'adapter les dépôts et les transactions ; elle ne se fait pas par un simple changement de variable d'environnement. Cette migration n'est pas fournie par le présent README.

## Dépannage

| Symptôme | Vérifications et action |
| --- | --- |
| L'application ne démarre pas | Vérifier Python 3.13, l'environnement choisi et l'installation de `requirements.txt` ; lire le terminal |
| Le traitement échoue avec un message générique | Consulter le journal de l'application ; relever l'action et le type de fichier sans exposer de données confidentielles |
| Import MRR refusé | Vérifier les feuilles, colonnes, scénarios, cellules incomplètes et diagnostics d'import |
| PS absents de la base | Vérifier l'import PS, les identités et scénarios, puis refaire le transfert et la génération |
| Export bloqué | Lire les erreurs de validation et les points à compléter ; distinguer une donnée manquante d'un échec de création Excel |
| Aucun PCA exploitable | Examiner les périodes et motifs de quarantaine, pas uniquement le nombre de factures reçues |
| Disponibilité FAE indéterminée | Vérifier la complétude de la lecture API et les critères avant de conclure à l'absence de FAE |
| Extraction lente | Examiner pagination, volume, cache et appels détaillés ; ne pas retirer un filtre métier sans analyse |
| Publication Microsoft refusée | Vérifier les accès Power BI **et** SharePoint/Graph, le modèle et le fichier source |
| Source SharePoint absente ou ambiguë | Renseigner `OVERDUE_SHAREPOINT_SOURCE_URL` et vérifier qu'elle correspond à une source déclarée du modèle |
| Source distante modifiée | Refaire la comparaison et l'aperçu avant publication |
| Brouillon introuvable | Vérifier le compte système et l'emplacement réel de la base SQLite |
| Prédiction indisponible | La page est encore en préparation ; ne pas interpréter cela comme une erreur d'installation |

## Contribution et publication

### Règles de maintenance

- Conserver une séparation entre interface, calcul métier, stockage et connecteurs.
- Ajouter des tests ciblés aux changements de règles de calcul ou de persistance.
- Ne pas modifier les fichiers RAW pour corriger un résultat.
- Documenter les changements de format, de scénario ou de configuration.
- Présenter dans les demandes de fusion le problème, le résultat attendu, les contrôles réalisés et les limites restantes.
- Éviter de journaliser des jetons ou des données clients ; utiliser des jeux de test synthétiques lorsque possible.

### Vérification avant GitHub

La copie de livraison a été nettoyée : configuration privée, classeurs clients, résultats d’analyse, modèles entraînés, caches et environnements ont été retirés du dossier et conservés séparément sur le poste de préparation. Les notebooks sont livrés sans sorties enregistrées. Les fichiers de test utilisent des identités anonymisées ; le modèle de référentiel ne contient que des en-têtes. Toute modification ultérieure impose une nouvelle vérification avant publication.

Avant tout commit :

1. Examiner les fichiers suivis et proposés à l'ajout.
2. Exclure secrets, données clients, bases SQLite, caches, exports et modèles entraînés.
3. Nettoyer les sorties et pièces jointes des notebooks destinés au dépôt.
4. Vérifier les chemins locaux et les identifiants d'environnement dans les exemples.
5. Utiliser le dépôt et la politique de visibilité approuvés par l'entreprise.

Si Git est initialisé :

```powershell
git status --short
git diff --cached --stat
git diff --cached
```

Un `.gitignore` ne retire pas un secret déjà suivi ou présent dans l'historique Git. Faire traiter toute exposition par l'administrateur et renouveler les secrets concernés.

### Licence et support

Aucune autorisation de redistribution ne doit être déduite de ce README. Faire définir par l'entreprise la licence, les propriétaires du dépôt et le canal de support. Respecter aussi les licences des dépendances et des ressources intégrées, notamment celle de la police dans `static/fonts/`.

## Glossaire

| Terme | Définition |
| --- | --- |
| MRR | Revenu mensuel récurrent |
| PS | Professional Services, prestations ponctuelles |
| BC / SF | Board - Forecast / Sales - Funnel |
| PCA | Produits constatés d'avance |
| FAE | Factures à établir |
| Clôture | Date de référence de fin de période comptable |
| Date de paiement attendue | Prévision de règlement, distincte de l'échéance contractuelle |
| Censure à droite | Paiement non observé à la date de coupure de l'analyse |
| Référentiel | Données et correspondances métier utilisées pour compléter les calculs |
