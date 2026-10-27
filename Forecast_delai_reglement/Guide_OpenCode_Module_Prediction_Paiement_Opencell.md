# Guide d’implémentation de A à Z — Module de prédiction de la date de paiement attendue
## Projet Opencell — BIOS Expertise Madagascar
**Version :** 1.0 — 22 octobre 2026  
**Usage :** guide de travail et prompts d’implémentation pour OpenCode  
**Langage :** Python · **Exploration :** JupyterLab · **Application cible :** module réutilisable dans le générateur de base de facturation

---

## 0. Comment utiliser ce guide avec OpenCode

Ce guide est la spécification opérationnelle de référence. Implémenter une sous-tâche à la fois, exécuter ses tests, examiner les résultats et ne passer à la suivante que si ses critères d’acceptation sont satisfaits. Ne jamais demander à l’agent de « tout coder » en une seule passe.

### Règles impératives pour OpenCode

1. Lire le dépôt et les fichiers existants avant de modifier quoi que ce soit.
2. Ne jamais écraser le fichier Excel source.
3. Ne jamais inventer une valeur manquante, un paiement, une date ou une règle métier.
4. Garder une trace des lignes exclues et du motif d’exclusion.
5. Ne pas entraîner le modèle sur les événements `Forecast` à prédire.
6. Éviter toute fuite de cible : une variable utilisée doit être disponible à la date de prédiction.
7. Ne pas déclarer le modèle « publiable » tant que les contrôles de données, les tests temporels et la comparaison aux baselines ne sont pas passés.
8. Préférer une méthode simple démontrablement performante à un modèle complexe non justifié.
9. Les résultats d’EDA doivent être générés par le code depuis le classeur réel, pas écrits manuellement.
10. Chaque sous-tâche doit livrer : code, tests, rapport, journal de décision et commande de reproduction.

### Prompt maître pour OpenCode

> Tu travailles dans le dépôt du projet Opencell de BIOS Expertise Madagascar. Lis d’abord `README`, l’arborescence, les notebooks et les modules existants. Lis ce guide en entier. Avant toute modification, propose un plan de fichiers et identifie les risques de régression. Implémente uniquement la sous-tâche demandée, avec fonctions typées, logs, tests `pytest`, sorties reproductibles et documentation. Ne modifie jamais la source brute. N’invente aucune règle métier : marque toute règle non confirmée comme `OPEN_DECISION`. Après l’implémentation, exécute les tests concernés, rapporte les fichiers modifiés, les commandes exécutées, les résultats et les limites restantes. Ne prétends pas qu’une validation a réussi si elle n’a pas été exécutée.

---

# 1. Résumé du besoin et contrat métier

## 1.1 Objectif final

À partir d’un fichier MRR/Revenue, l’application Opencell génère automatiquement une base de facturation prévisionnelle. Pour chaque ligne de facturation future éligible, le module Data Science ajoute une **date de paiement attendue prédite** et, lorsque cela est estimable, un intervalle ou des quantiles d’incertitude.

Le MRR et les règles d’expansion sont des entrées métier ; le module ne prédit pas le MRR. Le modèle ne doit pas modifier les dates de paiement réellement observées et ne doit pas écrire une prédiction dans `Date paid`.

## 1.2 Questions à résoudre

- **Q1 — Prédiction :** l’historique des règlements permet-il d’estimer la date de paiement mieux que la date théorique/source, et avec quelle incertitude ?
- **Q2 — Prévision de cash :** utiliser les dates prédites améliore-t-il la prévision mensuelle d’encaissement par rapport aux dates théoriques ?
- **Q3 — Choix de méthode :** selon le profil client et la qualité de son historique, faut-il sélectionner la médiane historique ou un modèle de survie ?

## 1.3 Population à prédire

La règle à coder et tester est :

- `Source == "Forecast"`;
- `Payment status` normalisé en `False`, c’est-à-dire `Unpaid`;
- date prévue de facturation disponible et postérieure à la date de clôture sélectionnée;
- ligne représentant un événement de facturation, pas une ligne d’accrual ou un avoir;
- identité de l’événement suffisamment fiable pour éviter les doublons entre scénarios.

**Attention :** dans le classeur fourni, les lignes `Forecast` observées sont actuellement au statut texte `Unpaid`; les colonnes de dates attendues sont remplies sur les exemples contrôlés. Il faut néanmoins recalculer ces contrôles à chaque import. Le critère de date doit utiliser la **date prévue de facturation** convenue avec le métier. Si `Invoice date` est la date prévue de facture pour les lignes Forecast, confirmer cette interprétation avec le responsable Opencell. Ne pas utiliser `Date payment expected` comme filtre d’éligibilité si cette colonne est une date théorique de paiement à comparer.

## 1.4 Historique utilisable

- Sources historiques principales : `Legacy` et `Pennylane`.
- Population principale à évaluer : lignes `TransType == "Invoice"` dont le paiement peut être interprété de façon fiable.
- Les lignes ouvertes peuvent être utilisées comme observations censurées à la date de clôture, si l’on connaît leur statut réel à cette date.
- `Credit note`, `Accrual`, `Forecast` historique et lignes sans source : conserver dans le rapport qualité, mais ne pas les mélanger automatiquement aux factures payées pour calculer les délais.
- Les factures touchées par un avoir mal interprété comme paiement sont exclues du label d’apprentissage tant que le paiement réel n’est pas confirmé.
- Un délai long n’est pas à lui seul une anomalie : ne pas plafonner automatiquement les délais à 365 jours.

---

# 2. Audit du classeur reçu : constat initial à vérifier par le code

Fichier analysé : `20260930_Revenue_f20261005_a20260930.xlsx`.

## 2.1 Structure constatée

Le classeur contient deux feuilles :

- `Revenue_database` : 44 colonnes;
- `Query1` : 47 colonnes, avec des champs dérivés supplémentaires tels que `Key`, `Aging Bucket` et `Days Past Due`.

Les deux feuilles affichent 227 054 lignes de données (hors en-tête) dans la lecture initiale. Cette égalité de nombre de lignes **ne prouve pas** que les lignes sont identiques ni que les deux feuilles ont le même grain. Le code d’audit doit comparer les colonnes communes et les multiplicités des clés.

### Répartition initiale relevée dans `Revenue_database`

| Champ | Valeurs observées | Nombre observé |
|---|---|---:|
| `Source` | Legacy | 118 928 |
| `Source` | Pennylane | 67 224 |
| `Source` | Forecast | 37 610 |
| `Source` | vide | 3 292 |
| `Payment status` | Paid | 118 566 |
| `Payment status` | True | 58 500 |
| `Payment status` | Unpaid | 39 474 |
| `Payment status` | False | 7 222 |
| `Payment status` | vide | 3 292 |
| `Deal status` | Backlog | 223 904 |
| `Deal status` | Open | 2 390 |
| `Deal status` | Closed | 760 |
| `Scenario` | Sales - Funnel | 113 878 |
| `Scenario` | Board - Forecast | 113 176 |
| `TransType` | Invoice | 144 376 |
| `TransType` | Forecast | 38 056 |
| `TransType` | Accrual | 31 214 |
| `TransType` | Credit note | 10 116 |
| `Revenue category` | License | 180 566 |
| `Revenue category` | Services | 35 396 |

Ces nombres sont des **constats exploratoires initiaux**, pas des totaux financiers validés. Reproduire ces statistiques depuis le fichier dans un script versionné et générer un rapport horodaté.

## 2.2 Points de vigilance déjà visibles

1. **Statuts hétérogènes :** `Paid`, `Unpaid`, `True`, `False`. Il faut une normalisation explicite, sans conversion implicite de chaînes.
2. **Présence de `Credit note` et `Accrual` :** ne pas assimiler automatiquement une note de crédit à un paiement.
3. **Lignes sans source :** 3 292 lignes dans le premier comptage; elles doivent être mises en quarantaine analytique jusqu’à explication.
4. **Deux scénarios :** `Sales - Funnel` et `Board - Forecast`. Une même opportunité/lignée peut apparaître dans les deux; les lignes ne doivent pas être comptées deux fois pour l’apprentissage ou la prévision consolidée.
5. **Grain inconnu :** la présence de périodes, scénarios, lignes de facture et lignes d’accrual implique de démontrer ce que représente une ligne.
6. **Dates Excel :** certaines dates peuvent être stockées en nombre Excel ou en chaînes. Les parser en dates réelles et contrôler les valeurs impossibles.
7. **Contradictions de paiement :** un statut payé peut coexister avec une date de paiement absente ou une date incohérente; ce sont des cas à auditer, pas à remplir arbitrairement.

## 2.3 Statut cible obligatoire

La valeur métier demandée est :

- `Paid` / `True` → `payment_status_norm = True`;
- `Unpaid` / `False` → `payment_status_norm = False`;
- valeur vide ou non reconnue → `payment_status_norm = <NA>` et `status_quality = "UNKNOWN"`.

**Important :** le booléen normalisé signifie « payé ou non payé », pas « éligible à l’entraînement ». Une ligne `Credit note` avec `True` n’est pas automatiquement une facture payée valide. Le statut est une dimension parmi plusieurs contrôles.

---

# 3. Architecture du dépôt à créer ou adapter

Ne pas réorganiser tout le dépôt sans l’avoir audité. Si les répertoires équivalents existent déjà, les réutiliser.

```text
projet_opencell/
├── data/
│   ├── raw/                 # fichiers source, lecture seule
│   ├── interim/             # copies converties et normalisées
│   ├── processed/           # tables d’analyse validées
│   ├── reports/             # rapports EDA/qualité/validation
│   └── outputs/             # résultats de backtesting et prédictions
├── notebooks/
│   ├── 00_audit_source.ipynb
│   ├── 01_eda_qualite.ipynb
│   ├── 02_construction_cible.ipynb
│   ├── 03_baselines.ipynb
│   ├── 04_modeles_survie.ipynb
│   ├── 05_backtesting_temporel.ipynb
│   └── 06_analyse_cash.ipynb
├── src/opencell_payment/
│   ├── config.py
│   ├── io.py
│   ├── schema.py
│   ├── normalize.py
│   ├── quality.py
│   ├── event_identity.py
│   ├── targets.py
│   ├── features.py
│   ├── split.py
│   ├── metrics.py
│   ├── baselines.py
│   ├── survival_models.py
│   ├── selector.py
│   ├── predict.py
│   ├── report.py
│   └── integration.py
├── tests/
│   ├── test_normalize.py
│   ├── test_quality.py
│   ├── test_event_identity.py
│   ├── test_targets.py
│   ├── test_no_leakage.py
│   ├── test_split.py
│   ├── test_metrics.py
│   ├── test_predict.py
│   └── test_integration.py
├── pyproject.toml
├── README.md
└── docs/
    ├── data_dictionary.md
    ├── business_rules.md
    ├── model_card.md
    └── decisions.md
```

---

# 4. Sous-tâche A — Environnement reproductible

## A1. Vérifier l’environnement

**Livrable :** `README.md`, `pyproject.toml` ou fichier de dépendances, commande de test reproductible.

Dépendances de base :

```bash
python -m pip install --upgrade pip
python -m pip install pandas numpy openpyxl pyarrow matplotlib seaborn scipy statsmodels scikit-learn lifelines pytest jupyterlab
```

Ne pas installer `scikit-survival` ou une forêt de survie avant d’avoir vérifié la compatibilité et l’intérêt. Le modèle complexe est optionnel, pas une condition du projet.

### Prompt OpenCode A1

> Audite l’environnement Python et les dépendances existantes du dépôt. Ne crée pas un second environnement si un environnement projet est déjà défini. Propose un `pyproject.toml` minimal et reproductible avec pandas, numpy, openpyxl, pyarrow, matplotlib, seaborn, scipy, statsmodels, scikit-learn, lifelines, pytest et jupyterlab, en respectant les versions déjà compatibles. Ajoute les instructions d’installation Windows et les commandes `pytest`. Ne lance aucune analyse métier dans cette sous-tâche.

## A2. Configuration centralisée

Créer une configuration unique contenant le chemin source, le nom des feuilles, le format des dates, le paramètre de clôture, les valeurs de statut reconnues, les colonnes de date et les seuils qualité. Les seuils doivent être configurables et justifiés; ne pas les disperser dans les notebooks.

### Prompt OpenCode A2

> Crée `config.py` avec une configuration typée pour chemins, noms de feuilles, date de clôture, colonnes, statuts, catégories TransType et seuils d’alerte. Les règles inconnues doivent porter le commentaire `OPEN_DECISION`. Ajoute des tests de validation de configuration et un exemple `.env.example` uniquement si le projet utilise déjà des variables d’environnement. Aucun secret ni chemin personnel ne doit être codé en dur.

---

# 5. Sous-tâche B — Import et audit de schéma

## B1. Lire le fichier sans le modifier

**Livrables :** schéma JSON/Markdown, nombre de lignes par feuille, types, empreinte SHA-256, rapport d’import.

- Lire `Revenue_database` et `Query1`.
- Conserver la source en lecture seule.
- Comparer colonnes, types, valeurs manquantes et colonnes calculées.
- Vérifier si `Query1` est une transformation de `Revenue_database` ou une autre vue.
- Ne pas supposer que la feuille ayant le plus de colonnes est la meilleure source.

### Code de départ : `src/opencell_payment/io.py`

```python
from pathlib import Path
import hashlib
import pandas as pd

def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

def read_revenue_workbook(path: str | Path) -> dict[str, pd.DataFrame]:
    path = Path(path)
    if not path.exists():
        raise FileNotFoundError(path)
    xls = pd.ExcelFile(path)
    required = {"Revenue_database", "Query1"}
    missing = required - set(xls.sheet_names)
    if missing:
        raise ValueError(f"Feuilles manquantes: {sorted(missing)}")
    return {
        "Revenue_database": pd.read_excel(path, sheet_name="Revenue_database"),
        "Query1": pd.read_excel(path, sheet_name="Query1"),
    }
```

Pour un classeur volumineux, mesurer le temps et la mémoire. Ne pas passer à une lecture partielle silencieuse. Si nécessaire, utiliser un import en flux `openpyxl`/CSV/Parquet avec tests d’équivalence.

### Prompt OpenCode B1

> Implémente l’import en lecture seule et l’audit de schéma du classeur `20260930_Revenue_f20261005_a20260930.xlsx`. Génère un rapport avec feuille, dimensions, colonnes, types, valeurs manquantes, cardinalités, empreinte SHA-256 et temps d’exécution. Compare les colonnes communes de `Revenue_database` et `Query1`, avec doublons et multiplicités. N’affirme pas que les feuilles sont équivalentes sans preuve. Les rapports doivent être reproductibles.

## B2. Comparer les feuilles

Comparer les colonnes communes après une normalisation technique non destructive (espaces, représentation des dates, types). Rapporter :

- lignes strictement identiques;
- lignes présentes seulement dans une feuille;
- doublons exacts et doublons par clé candidate;
- écarts de valeurs sur colonnes communes;
- totaux des montants par source, type, scénario et période.

**Critère d’acceptation :** décision documentée sur la feuille de référence et sur les champs dérivés retenus.

---

# 6. Sous-tâche C — Normalisation des données

## C1. Normaliser `Payment status`

### Code de départ : `normalize.py`

```python
import pandas as pd

def normalize_payment_status(series: pd.Series) -> pd.Series:
    """Retourne True=Paid, False=Unpaid, <NA>=inconnu."""
    mapping = {
        "paid": True,
        "true": True,
        "unpaid": False,
        "false": False,
    }
    normalized = series.astype("string").str.strip().str.casefold().map(mapping)
    return normalized.astype("boolean")
```

Tester les valeurs `Paid`, `paid`, `TRUE`, `True`, `Unpaid`, `False`, vide, `None`, `N/A`, chaîne inconnue. Les valeurs non reconnues ne doivent pas être converties en `False`.

### Prompt OpenCode C1

> Implémente et teste la normalisation de `Payment status` conformément à la règle : Paid/True → booléen True; Unpaid/False → booléen False; vide/inconnu → NA. Ajoute une colonne source conservée, `payment_status_norm` et `status_quality`. Ne modifie jamais la valeur d’origine. Produis un tableau de mapping des valeurs source vers la valeur normalisée et le nombre de cas inconnus.

## C2. Normaliser dates, montants et chaînes

- Convertir les dates Excel/chaînes en `datetime64[ns]`.
- Détecter les dates impossibles et les valeurs numériques suspectes.
- Convertir les montants en numérique sans supprimer silencieusement les erreurs.
- Normaliser les espaces des identifiants sans détruire les zéros ou les segments significatifs.
- Ne pas transformer une chaîne vide en zéro pour un montant ou une date.
- Conserver les colonnes brutes avec suffixe `_raw` ou une copie source.

### Prompt OpenCode C2

> Crée `normalize.py` pour parser dates, montants et identifiants sans perte silencieuse. Fournis pour chaque colonne un compte de conversions réussies, manquantes, invalides et ambiguës. Préserve les valeurs brutes. N’infère pas une date à partir d’un champ différent sans règle confirmée. Ajoute des tests pour dates Excel, dates texte, cellule vide, montant texte et format invalide.

---

# 7. Sous-tâche D — EDA complet et audit de qualité

L’EDA doit répondre à une question métier à chaque graphique. Il ne s’agit pas seulement de produire des histogrammes.

## D1. Rapport de complétude

Pour toutes les colonnes, produire :

- nombre et pourcentage manquants;
- nombre de valeurs distinctes;
- types observés;
- valeurs les plus fréquentes;
- manquants par `Source`, `TransType`, `Payment status`, `Scenario`, `Revenue category`;
- matrice de complétude pour les colonnes critiques.

Colonnes critiques initiales : `Source`, `TransType`, `Payment status`, `Invoice ID`, `Invoice date`, `Date paid`, `Date payment expected`, `Due date`, `Payment terms`, `End customer`, `Long code`, `Revenue category`, `Revenue sub-category`, `Base Amount Ex VAT`, `Amount Inc VAT`, `Scenario`, `Period`.

## D2. Contrôles de cohérence temporelle

Créer des indicateurs, sans exclure automatiquement les lignes :

- `Date paid < Invoice date`;
- `Date paid < Period start date` si cette relation est pertinente;
- `Due date < Invoice date`;
- `Date payment expected < Invoice date`;
- date prévue de facture manquante sur Forecast;
- date de paiement présente alors que statut normalisé = False;
- date de paiement absente alors que statut normalisé = True;
- dates futures dans un historique déjà clos;
- durée négative ou impossible.

Le responsable métier doit confirmer quelle date est la **date de facture prévue** pour les lignes Forecast. Ne pas mélanger `Invoice date`, `Accrual date`, `Period` et `Date payment expected`.

## D3. Contrôles de montants

Examiner :

- montant HT nul, négatif ou extrêmement élevé;
- montant TTC inférieur au HT lorsque ce n’est pas explicable par le taux de TVA;
- cohérence `Amount Inc VAT ≈ Base Amount Ex VAT + Amount VAT`;
- montant nul ou signe négatif sur une facture;
- signe des avoirs;
- doublons et montants répétés par scénario;
- distribution des montants par catégorie, client, source et statut.

Ne pas traiter automatiquement les montants négatifs comme erronés : ils peuvent être des avoirs ou corrections.

## D4. Contrôle des identifiants et du grain

Déterminer si le grain est :
- ligne de revenu par mois;
- ligne de facture;
- ligne de facture et période;
- événement Forecast décliné par scénario;
- ligne d’accrual.

Créer des comptages séparés par `Invoice ID`, `Invoice Line ID`, `Long code`, client, période, type et scénario. La clé `Invoice ID` seule ne doit pas être supposée unique.

## D5. Contrôle des scénarios

Le classeur comprend `Sales - Funnel` et `Board - Forecast`. Tester si les mêmes événements existent dans les deux scénarios avec des montants identiques ou différents.

- Ne pas sommer les deux scénarios comme s’ils se réalisaient simultanément.
- L’entraînement historique ne doit pas compter deux fois une même facture uniquement parce qu’elle est représentée dans deux scénarios.
- Les prédictions de paiement doivent être invariantes au scénario si les règles métier le confirment : une même ligne économique et une même date de facture ne doivent pas avoir des délais différents uniquement à cause du scénario commercial.
- La base de sortie peut contenir les deux scénarios, mais les agrégations de cash doivent être calculées scénario par scénario.

## D6. EDA des délais de règlement

Sur la population historique qualifiée :

- histogramme et densité des délais;
- médiane, moyenne, quartiles, P10/P25/P50/P75/P90;
- proportion payée à 0–15, 16–30, 31–60, 61–90, 91–180, >180 jours;
- délai par client, catégorie, sous-catégorie, terme contractuel, montant et période;
- nombre d’observations et taux de censure par groupe;
- tendances temporelles et changements de comportement;
- dispersion intra-client, stabilité et taille d’échantillon par client.

**Ne pas** tirer de conclusion client à partir d’un groupe minuscule sans afficher son effectif. Anonymiser les figures et limiter les groupes reconnaissables.

## D7. Rapports attendus

Produire dans `data/reports/eda/` :

- `data_profile.html` ou Markdown;
- `missingness.csv`;
- `status_mapping.csv`;
- `quality_issues.csv`;
- `duplicate_audit.csv`;
- `source_sheet_comparison.csv`;
- `payment_delay_summary.csv`;
- figures PNG;
- `eda_decisions.md` listant les décisions et questions ouvertes.

### Prompt OpenCode D

> Construis un pipeline EDA reproductible à partir du classeur réel. Il doit produire le profil de toutes les colonnes, les manquants, les valeurs distinctes, les contrôles temporels et financiers, le grain, les doublons, la comparaison des feuilles et les distributions de délais par client/catégorie/montant/termes. Chaque anomalie doit être exportée avec un identifiant de ligne source, un motif et une gravité. Génère les figures et les tableaux automatiquement. Ne supprime aucune ligne dans l’EDA; toute exclusion sera une étape explicite après revue.

---

# 8. Sous-tâche E — Règles projet et classification des revenus

## E1. Codes de projet confirmés

Règles fournies par le métier :

- `SU...` → catégorie `License`;
- `PS...` → catégorie `Professional services` (à rapprocher de la valeur source `Services` si c’est la nomenclature utilisée dans le classeur);
- le trigramme après le préfixe de catégorie identifie le client, par exemple `ALQ` pour Alpiq, `BAB` pour Babilou;
- la partie finale du code désigne le projet. Exemple : `SUALQ-FR-B2C` correspond au projet Retail B2C d’Alpiq;
- `NBN` = nouveau business non identifié; par défaut la sous-catégorie est `License enterprise SaaS`;
- `NBI` = nouveau business identifié, qui peut être `SU` ou `PS`; le nom client/projet peut déjà être porté par le code, par exemple `PSNBI-FR-MIN`.

Le format `SUXXX-XX-XXX` / `PSXXX-XX-XXX` est un principe de lecture, pas une validation de tous les codes existants. Les cas `SUNBN`, `PSNBI`, segments supplémentaires ou anciens formats doivent être inventoriés.

## E2. Règle de classification : prudence

Ne pas écraser `Revenue category` source. Ajouter par exemple :

- `revenue_category_source`;
- `revenue_category_from_code`;
- `category_rule_status`;
- `category_conflict_flag`.

Si `SU` indique License et la source indique Services, signaler un conflit plutôt que remplacer silencieusement. La règle de priorité doit être confirmée.

### Prompt OpenCode E

> Implémente un parseur de codes `SU`/`PS` qui extrait le préfixe, le code client, le code projet et les cas NBN/NBI. Conserve toujours le code brut. Ajoute des tests sur `SUALQ-FR-B2C`, `PS...`, `SUNBN`, `PSNBI-FR-MIN`, valeurs vides et formats inconnus. Compare la catégorie dérivée à la catégorie source sans l’écraser. Toute règle non confirmée doit produire un flag et être listée dans `docs/decisions.md`.

---

# 9. Sous-tâche F — Qualifier les labels historiques et les avoirs

## F1. États qualité

Attribuer à chaque ligne un statut de qualité, par exemple :

- `VALID_PAID`: facture payée, date de paiement plausible et label confirmé;
- `VALID_CENSORED`: facture ouverte à la date de clôture et durée observable fiable;
- `EXCLUDE_CREDIT_NOTE`: note de crédit ou ligne de correction non assimilable à une facture payée;
- `REVIEW_PAYMENT_CONTRADICTION`: statut/date/montant contradictoire;
- `REVIEW_MATCHING`: lettrage partiel ou multiple ambigu;
- `EXCLUDE_MISSING_IDENTITY`: identité facture non exploitable;
- `EXCLUDE_INVALID_DATE`: date critique invalide;
- `EXCLUDE_NON_INVOICE`: accrual, forecast historique ou autre type hors population;
- `UNKNOWN`: impossible à trancher.

Ces statuts sont une proposition d’implémentation et doivent être ajustés à la réalité des colonnes disponibles.

## F2. Avoirs et faux paiements

Une facture touchée par un avoir peut apparaître comme réglée dans l’extraction alors que l’encaissement n’a pas été reçu. Règle obligatoire :

1. Détecter les cas potentiels via `TransType`, statut, dates, signes de montants et informations de lettrage disponibles.
2. Enregistrer `quality_status`, `review_reason`, `review_evidence` et `source_row_id`.
3. Ne jamais remplacer la date de paiement par la date d’avoir.
4. Exclure du label d’apprentissage les cas contradictoires non résolus.
5. Réintégrer seulement après confirmation du paiement réellement encaissé.
6. Publier le nombre de lignes exclues par motif.

Si le classeur ne contient pas les liens de lettrage, il est impossible de certifier entièrement l’effet des avoirs à partir du seul fichier : ce sera une limite explicite et une demande de données complémentaire.

### Prompt OpenCode F

> Implémente le moteur de règles qualité des labels. Les cas d’avoirs, paiements partiels, lettrages multiples et contradictions ne doivent jamais être corrigés automatiquement. Ajoute des flags, une file de revue et un export CSV des cas. Les règles doivent être testées sur des exemples synthétiques. Mesure combien de lignes restent utilisables, censurées, exclues et en revue. Si le fichier ne permet pas de trancher, documente le manque de données.

---

# 10. Sous-tâche G — Construire la cible d’analyse de survie

## G1. Définition

Pour une facture historique qualifiée :

- `start_date` = date de facture réelle confirmée;
- `event_date` = date de paiement intégral confirmé;
- `cutoff_date` = date de clôture historique;
- `duration_days` = `event_date - start_date` si payée avant la clôture;
- sinon `duration_days` = `cutoff_date - start_date` avec `event_observed = 0` si ouverte et observable à la clôture.

**Ne pas utiliser** la date d’échéance comme date de paiement réelle. `Due date` sert à mesurer le retard par rapport au contrat, pas à créer le label de règlement.

Pour l’événement Forecast futur, la sortie visée est :

`predicted_payment_date = planned_invoice_date + predicted_payment_delay_days`.

Il faut définir la convention d’arrondi et le comportement si la prédiction tombe avant la clôture. Aucune correction silencieuse n’est permise.

## G2. Censure et snapshot

Une facture encore ouverte n’est pas automatiquement un impayé définitif. Elle est une observation censurée uniquement si le statut est fiable et si la date à laquelle son état est observé est connue. Un fichier extrait après la clôture ne permet pas à lui seul de reconstituer un snapshot historique parfait.

### Prompt OpenCode G

> Construis `targets.py` qui crée la durée de règlement et l’indicateur de censure à partir de dates et statuts qualifiés. La date de clôture est un paramètre obligatoire. Bloque les durées négatives, les dates de paiement postérieures à la clôture dans un snapshot de cette clôture, et les labels incohérents. Ajoute des tests pour facture payée, ouverte/censurée, paiement avant facture, facture après clôture, statut inconnu et date manquante. N’invente jamais une date.

---

# 11. Sous-tâche H — Construire les variables sans fuite

## H1. Variables candidates

À confirmer par disponibilité réelle à la date de prédiction :

- client (`End customer`, `Billable customer`, code client extrait);
- catégorie/sous-catégorie de revenu;
- conditions de paiement et terme contractuel;
- montant HT/TTC et devise;
- type de service/licence;
- historique client calculé uniquement sur le passé;
- médiane, moyenne robuste, dispersion, nombre de factures payées antérieures;
- tendance récente du délai client;
- ancienneté de la relation si calculable sans fuite.

## H2. Variables interdites ou à risque

Ne pas utiliser directement comme features :

- `Date paid`;
- durée réelle calculée sur la facture cible;
- statut futur ou statut mis à jour après la date de prédiction;
- `Collections`, `VATAR_Booked`, `VATAR_Due` ou variables postérieures au paiement sans preuve de disponibilité;
- `Days Past Due` calculé à une date postérieure à la prédiction;
- colonnes dérivées de la cible;
- les données du futur dans les agrégats client.

Le nom d’une colonne ne suffit pas pour décider : chaque feature doit avoir une définition métier, sa date de disponibilité et un test anti-fuite.

### Prompt OpenCode H

> Crée `features.py` avec des variables explicables et calculées « as of » la date de clôture. Documente chaque feature, sa source, sa date de disponibilité et le risque de fuite. Les agrégats client doivent être calculés uniquement avec les factures connues avant la date de prédiction. Ajoute des tests qui vérifient qu’ajouter des paiements futurs ne modifie pas les features calculées pour une clôture passée.

---

# 12. Sous-tâche I — Baselines avant modèles

La médiane n’est pas un obstacle à battre à tout prix : elle est une méthode candidate. Le projet doit comparer équitablement les méthodes sur le même protocole.

## I1. Baselines requises

1. **Date théorique/source** : référence métier existante, si la sémantique est validée.
2. **Médiane globale** : délai médian historique global.
3. **Médiane catégorie** : par catégorie de revenu, si effectif suffisant.
4. **Médiane client** : seulement si assez d’historique fiable.
5. **Médiane client repliée** : client → catégorie → global selon des règles de confiance.

Les seuils minimum d’historique doivent être sélectionnés sur validation, pas choisis pour rendre un résultat favorable.

## I2. Mesures

Pour les factures payées observées dans la fenêtre de test :

- MAE en jours;
- médiane de l’erreur absolue;
- biais moyen (prédiction moins réel);
- proportion à ±7, ±15, ±30 jours;
- erreur de date comparée à la date théorique;
- métriques de cash mensuel : erreur absolue et biais des montants encaissés agrégés par mois.

Ne pas calculer une MAE classique sur les lignes censurées comme si leur date de paiement était connue.

### Prompt OpenCode I

> Implémente les baselines de date théorique et de médiane globale/catégorie/client. Le choix client doit utiliser uniquement l’historique disponible au moment de prédire. Crée des métriques de délai et de cash, en excluant correctement les observations censurées des métriques d’erreur de date. Génère un tableau comparatif et un rapport de couverture. Ne sélectionne pas encore de modèle final.

---

# 13. Sous-tâche J — Modèles de survie

## J1. Kaplan-Meier

Utiliser Kaplan-Meier pour estimer la distribution du délai, gérer la censure et obtenir des quantiles uniquement lorsque la distribution les identifie. Si P90 n’est pas estimable dans le support observé, le laisser absent avec un code de raison.

## J2. Cox

Tester Cox si l’effectif, le nombre d’événements et les covariables sont suffisants. Vérifier :
- convergence;
- colinéarité;
- hypothèse de risques proportionnels;
- stabilité des coefficients;
- observations influentes;
- validation temporelle.

Ne pas interpréter un coefficient comme causal.

## J3. Modèle plus complexe

Random Survival Forest ou autre modèle ne doit être ajouté que si les modèles plus simples montrent une faiblesse démontrée et si le volume de données permet une validation crédible. Pas de complexité pour la forme.

## J4. Sortie P50 et incertitude

La date centrale recommandée est la médiane conditionnelle (P50) du délai, si elle est estimable. L’intervalle peut être produit via P25/P75 ou P10/P90 selon la validation. L’incertitude de modèle et l’incertitude commerciale ne doivent pas être confondues.

### Prompt OpenCode J

> Implémente Kaplan-Meier puis Cox dans `survival_models.py`, en utilisant uniquement la population qualifiée et une validation temporelle. Ajoute des diagnostics, vérifications de convergence et rapport de censure. Produis P50 et quantiles seulement lorsqu’ils sont estimables. Compare chaque modèle aux baselines sur le même jeu de test. Toute difficulté de taille d’échantillon doit être signalée plutôt que contournée.

---

# 14. Sous-tâche K — Sélection automatique médiane / modèle

## K1. Principe

Pour chaque profil client, la méthode retenue est celle qui démontre la meilleure performance sur validation, sous réserve d’une confiance suffisante. Le modèle ne doit pas être sélectionné sur les mêmes données que celles utilisées pour afficher sa performance finale.

Exemple de repli :

1. médiane client si effectif suffisant, comportement suffisamment stable et bonne performance passée;
2. modèle de survie validé si l’historique individuel est faible ou évolutif et que le modèle améliore réellement la performance;
3. médiane catégorie si données client insuffisantes;
4. médiane globale ou règle métier documentée en dernier recours.

Ce classement est une proposition à tester, pas une règle à déclarer vraie sans validation.

## K2. Confiance

Créer des champs explicites :

- `prediction_method`;
- `prediction_confidence` ou `confidence_level`;
- `history_count`;
- `history_recency_days`;
- `history_stability`;
- `validation_sample_size`;
- `fallback_reason`;
- `prediction_status`.

Éviter une pseudo-probabilité de confiance non calibrée. Préférer des niveaux documentés (par exemple `HIGH`, `MEDIUM`, `LOW`) associés à des seuils validés.

### Prompt OpenCode K

> Crée `selector.py` qui choisit entre médiane client, médiane catégorie, médiane globale et modèle de survie à partir des résultats du backtesting et de règles de couverture/stabilité. Les seuils sont configurables et justifiés par validation. En cas d’absence de preuve, utiliser le repli simple et afficher la raison. Teste la stabilité du sélecteur et vérifie qu’il ne consulte aucune métrique calculée sur le jeu de test final.

---

# 15. Sous-tâche L — Validation temporelle et publication

## L1. Protocole

- Séparer train et test dans le temps, jamais par tirage aléatoire simple.
- À chaque date de simulation, ne fournir au modèle que les données connues à cette date.
- Réentraîner ou recalculer les statistiques de référence uniquement avec le passé.
- Garder un test final intact.
- Enregistrer la date de clôture, la période d’entraînement, la période de test, les exclusions et la version du code.

## L2. Comparaison aux dates théoriques

Pour chaque période historique close :
1. reconstruire la base de facturation qui aurait été connue à cette date;
2. prédire les dates de paiement;
3. comparer les encaissements mensuels calculés avec dates prédites, dates théoriques et dates réellement observées;
4. mesurer les erreurs de montants par mois;
5. expliquer les mois affectés par une facture majeure ou une donnée manquante.

## L3. Critères de publication

Le modèle n’est publiable que si :
- schéma et sémantique des colonnes critiques sont confirmés;
- population d’entraînement définie et reproductible;
- contradictions de paiement traitées et auditées;
- fuite de cible absente;
- validation temporelle exécutée;
- performance comparée à la date théorique et aux médianes;
- couverture de prédiction et cas de repli rapportés;
- quantiles d’incertitude fiables ou explicitement indisponibles;
- tests unitaires et d’intégration passent;
- modèle et paramètres versionnés;
- fiche modèle et limites documentées.

Ne pas fixer un seuil de MAE arbitraire sans accord métier. Le seuil d’acceptation doit être défini avec le responsable financier, en tenant compte de l’amélioration nécessaire pour les prévisions de cash.

### Prompt OpenCode L

> Implémente le backtesting temporel et le rapport de publication. Compare date théorique, médiane client/catégorie/globale et modèle de survie. Évalue la date sur les factures payées observées et le cash par mois sur une base agrégée cohérente. Préserve un test final intact. Le rapport doit pouvoir conclure « non concluant » ou « pas d’amélioration »; n’optimise pas les résultats après observation du test final.

---

# 16. Sous-tâche M — Contrat de sortie et intégration dans l’application

## M1. Colonnes à ajouter

Conserver toutes les colonnes métier d’entrée et ajouter au minimum :

- `Predicted payment date`;
- `Predicted payment delay days`;
- `Predicted payment P25` / `Predicted payment P75` ou quantiles validés;
- `Prediction method`;
- `Prediction status`;
- `Prediction confidence`;
- `History count`;
- `Fallback reason`;
- `Model version`;
- `Prediction cutoff date`;
- `Quality flags`.

Les noms finaux doivent suivre les conventions du dépôt. Ne jamais remplir `Date paid` pour une ligne Forecast.

## M2. Contrat de prédiction

- La ligne reste traçable à son événement de facturation.
- Les lignes exclues de prédiction restent dans la sortie avec un statut et une raison, si le besoin applicatif l’exige.
- La prédiction doit être reproductible à version de données, configuration et modèle égales.
- Une erreur de modèle sur une ligne ne doit pas faire disparaître toute la base; signaler la ligne et produire un rapport d’erreurs.
- Les montants et les scénarios sont préservés; l’agrégation de cash est calculée séparément par scénario.

### Prompt OpenCode M

> Intègre le prédicteur via une fonction indépendante de l’interface, par exemple `predict_forecast_rows(df, cutoff_date, model_bundle)`. Ne modifie pas les colonnes sources. Ajoute les colonnes de prédiction, méthode, confiance, version et raisons de repli. Teste que seules les lignes Forecast/Unpaid éligibles sont prédites et que les lignes historiques ne sont jamais réécrites. Teste l’invariance de la date prédite entre scénarios pour une même identité d’événement lorsque la règle est confirmée.

---

# 17. Sous-tâche N — Tests automatisés

Créer des tests unitaires pour :
- normalisation de statut;
- conversion des dates;
- règles de classification SU/PS/NBN/NBI;
- dates négatives ou incohérentes;
- avoir traité à tort comme paiement;
- doublons et scénarios;
- calcul de durée et censure;
- anti-fuite;
- split temporel;
- quantiles non estimables;
- sélection médiane/modèle;
- prédiction seulement sur Forecast Unpaid;
- conservation des colonnes originales;
- export Excel;
- reproductibilité.

### Prompt OpenCode N

> Crée une suite `pytest` à partir de petits jeux de données synthétiques couvrant les cas valides, manquants, contradictoires et limites. Aucun test ne doit dépendre d’un chemin local personnel ou du fichier réel complet. Ajoute un test d’intégration avec un petit classeur temporaire. Fournis la commande exacte et le résumé de tests. Ne neutralise pas un test qui échoue sans comprendre la cause.

---

# 18. Sous-tâche O — Documentation et gouvernance

Livrables :
- `docs/data_dictionary.md`;
- `docs/business_rules.md`;
- `docs/decisions.md`;
- `docs/model_card.md`;
- rapport EDA;
- rapport de backtesting;
- rapport d’exclusions et de revue;
- procédure de réentraînement;
- version du modèle et paramètres;
- consignes de surveillance après intégration.

La fiche modèle doit préciser : population, source, période, cible, censure, variables, exclusions, performances, couverture, incertitude, limites, cas d’usage interdits, date de validation et responsable de l’approbation.

### Prompt OpenCode O

> Rédige les documents de gouvernance à partir des sorties réelles du pipeline. Sépare clairement les règles confirmées, les décisions proposées, les résultats calculés et les questions ouvertes. N’écris pas « validé » ou « publiable » sans artefact de test correspondant. Inclue les limites liées aux avoirs, aux snapshots historiques, aux données manquantes et aux faibles effectifs par client.

---

# 19. Ordre de réalisation recommandé

| Ordre | Sous-tâche | Critère de sortie |
|---:|---|---|
| 1 | A — Environnement | environnement reproductible |
| 2 | B — Audit du classeur | source de référence et grain documentés |
| 3 | C — Normalisation | statut Paid/Unpaid et dates testés |
| 4 | D — EDA | rapport qualité complet et reproductible |
| 5 | E — Codes projet | règles SU/PS/NBN/NBI testées |
| 6 | F — Labels/avoirs | population fiable et exclusions tracées |
| 7 | G — Cible/censure | durée et événement validés |
| 8 | H — Features | dictionnaire sans fuite |
| 9 | I — Baselines | score de référence établi |
| 10 | J — Survie | diagnostics et scores temporels |
| 11 | K — Sélecteur | choix méthode justifié |
| 12 | L — Backtesting | comparaison date et cash |
| 13 | M — Intégration | contrat de sortie testé |
| 14 | N — Tests | suite complète verte |
| 15 | O — Gouvernance | fiche modèle et limites prêtes |

**Ne pas commencer par le modèle de Cox.** Commencer par B, C et D : l’identité des lignes, les statuts et les labels conditionnent toute performance future.

---

# 20. Décisions métier à obtenir avant de déclarer les données prêtes

Les questions suivantes doivent être adressées au responsable Opencell/finance et consignées dans `docs/decisions.md`.

1. Pour `Forecast`, quelle colonne est exactement la **date prévue de facturation** : `Invoice date`, `Accrual date`, `Period` ou une autre colonne ?
2. `Date payment expected` est-elle une date théorique existante, une échéance calculée ou une date déjà prédite ?
3. Quel statut de ligne Forecast est autorisé à la prédiction : `Deal status` `Open` uniquement, ou aussi `Backlog` ? La règle fournie indique que le statut de paiement doit être Unpaid, mais ne résout pas cette question.
4. Quel scénario est le scénario de référence pour la prévision consolidée ? Les deux scénarios doivent-ils toujours être produits séparément ?
5. Quelle est la clé métier garantissant qu’un événement Forecast des deux scénarios est la même ligne économique ?
6. La catégorie métier finale est-elle `Professional services` ou `Services` dans le schéma technique ?
7. Comment identifier de manière certaine un avoir appliqué à une facture et un paiement partiel/multiple ? Les identifiants de lettrage sont-ils disponibles ailleurs ?
8. Les paiements historiques représentent-ils le règlement intégral de la facture ou le premier règlement/dernier mouvement ?
9. Quelle règle de priorité appliquer si le code projet et `Revenue category` se contredisent ?
10. Quel seuil métier d’amélioration du cash est suffisant pour considérer la prédiction utile ?
11. Quelle date de snapshot est réellement disponible pour simuler une prédiction historique « telle qu’on l’aurait connue à l’époque » ?
12. Quels clients/catégories peuvent être affichés dans les figures du mémoire et quelle règle d’anonymisation appliquer ?

Une décision ouverte n’empêche pas l’EDA; elle empêche uniquement de déclarer la partie concernée validée.

---

# 21. Checklist « données prêtes pour modèle »

- [ ] Source brute sauvegardée et empreinte SHA-256 calculée.
- [ ] `Revenue_database` et `Query1` comparées; feuille de référence justifiée.
- [ ] Grain de chaque ligne démontré.
- [ ] Scénarios dédoublonnés logiquement sans perdre les sorties séparées.
- [ ] `Payment status` normalisé avec True/False/NA, sans ambiguïté.
- [ ] Sources et `TransType` normalisés et comptabilisés.
- [ ] Dates parsées, erreurs et relations temporelles rapportées.
- [ ] Contradictions avoir/paiement isolées et exclues tant que non résolues.
- [ ] Cible réelle de paiement et règle de censure validées.
- [ ] Population Forecast/Unpaid et date prévue de facture confirmées.
- [ ] Variables disponibles à la date de prédiction documentées.
- [ ] Absence de fuite testée.
- [ ] Baselines et protocole temporel établis avant entraînement.
- [ ] Modèle comparé à la date théorique et à la médiane.
- [ ] Métriques cash par mois calculées par scénario.
- [ ] Quantiles d’incertitude estimables ou explicitement absents.
- [ ] Tests automatisés passés.
- [ ] Fiche modèle, rapport d’exclusions et décisions ouvertes fournis.
- [ ] Responsable métier valide la signification de la sortie et les critères de publication.

---

# 22. Premier prompt concret à envoyer à OpenCode

> Lis ce guide et audite le dépôt existant sans modifier les fichiers métier. Première tâche uniquement : créer un script `scripts/audit_revenue_workbook.py` qui lit `data/raw/20260930_Revenue_f20261005_a20260930.xlsx` en lecture seule et produit :
> 1. dimensions et colonnes des feuilles `Revenue_database` et `Query1`;
> 2. valeurs distinctes et fréquences de `Source`, `Payment status`, `Deal status`, `Sales status`, `Scenario`, `TransType`, `Revenue category`;
> 3. complétude des colonnes critiques;
> 4. contrôle de normalisation `Paid/True → True`, `Unpaid/False → False`, valeurs inconnues → NA;
> 5. doublons exacts et clé candidate par scénario;
> 6. contrôle des dates et des types;
> 7. rapport Markdown et CSV dans `data/reports/eda/`.
>
> Le script doit être reproductible, testable, journaliser les erreurs, ne jamais modifier le classeur et ne pas entraîner de modèle. Ajoute des tests sur des données synthétiques. À la fin, affiche les commandes exécutées, les fichiers créés, les statistiques observées et les questions métier non résolues. Ne déclare pas les données prêtes tant que les écarts de grain, les scénarios et les contradictions de paiement ne sont pas expliqués.

---

## Conclusion

La priorité n’est pas d’obtenir immédiatement un modèle sophistiqué : elle est d’obtenir un historique dont la signification est fiable, une cible sans faux paiements, une identité d’événement sans double comptage et un protocole de validation temporelle crédible. La médiane historique reste une baseline forte. Le modèle de survie ne doit être retenu que là où les données et les tests montrent qu’il apporte une valeur additionnelle. La publication et l’intégration ne viennent qu’après cette démonstration.
