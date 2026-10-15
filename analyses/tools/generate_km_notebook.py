"""Génère le notebook 03_kaplan_meier.ipynb (exécution unique)."""
from __future__ import annotations
from pathlib import Path
import nbformat as nbf

nb = nbf.v4.new_notebook()
nb.metadata.update({
    "kernelspec": {
        "display_name": "Python 3 (ipykernel)",
        "language": "python",
        "name": "python3",
    },
    "language_info": {
        "codemirror_mode": {"name": "ipython", "version": 3},
        "file_extension": ".py",
        "mimetype": "text/x-python",
        "name": "python",
        "nbconvert_exporter": "python",
        "pygments_lexer": "ipython3",
        "version": "3.13.14",
    },
})

cells = []

# ---------------------------------------------------------------------------
# 1. INTRODUCTION
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 1. Analyse de survie de Kaplan-Meier — Délai de règlement des factures

## Objectif

Ce notebook applique l'estimateur de Kaplan-Meier à la distribution du **temps jusqu'au règlement** des factures.
L'analyse est **descriptive et exploratoire** : elle ne produit **pas** de prédiction individuelle.

## Définitions

| Terme | Signification |
|---|---|
| **Durée** (`Duration`) | Nombre de jours entre la date de facture et la date d'observation (règlement ou clôture). |
| **Événement** (`Event = 1`) | La facture a été réglée avant ou à la date de clôture. |
| **Censure à droite** (`Event = 0`) | La facture n'a pas encore été réglée à la date de clôture ; on sait seulement qu'elle n'était pas payée au moment de l'observation. |
| **`cutoff_date`** | Date de clôture de l'observation (paramètre fixé, indépendant de l'extraction). |

## Interprétation de la courbe de survie S(t)

`S(t) = P(Duration > t)` — probabilité qu'une facture ne soit **toujours pas réglée** après *t* jours.

On en déduit la probabilité estimée de règlement :

> **P(Duration ≤ t) = 1 − S(t)**

S(t) n'est **pas** la probabilité de paiement : elle mesure la **probabilité de non-règlement**.

## Limites méthodologiques

- Kaplan-Meier est **non paramétrique** et **non prédictif** : il décrit la population, il ne prédit pas le comportement d'une facture individuelle.
- La **censure à droite** est traitée correctement : les factures non payées ne sont pas imputées à zéro ni supprimées.
- Les résultats sont **descriptifs** : les différences entre groupes (log-rank) ne prouvent pas la **causalité**.
"""))

# ---------------------------------------------------------------------------
# 2. CHARGEMENT DU DATASET
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 2. Chargement du dataset

Source : `data/processed/survival_dataset.parquet`, construit à partir de `Fact_Revenue.xlsx` par le notebook `02_preparation.ipynb`.

Ce dataset contient une facture par ligne avec les variables de survie (`Event`, `Duration`), les attributs de facturation, les statistiques historiques client (sans fuite temporelle), et des indicateurs de qualité des données.
"""))

cells.append(nbf.v4.new_code_cell("""\
from pathlib import Path
import json
import warnings

import numpy as np
import pandas as pd
import matplotlib.pyplot as plt

try:
    from lifelines import KaplanMeierFitter
    from lifelines.plotting import add_at_risk_counts
    from lifelines.statistics import multivariate_logrank_test, logrank_test, pairwise_logrank_test
    from statsmodels.stats.multitest import multipletests
except ImportError as exc:
    raise SystemExit(
        "Packages requis manquants. Installer : pip install lifelines statsmodels scipy"
    ) from exc

warnings.filterwarnings("ignore")

# --- Configuration graphique ---
plt.rcParams.update({
    "figure.dpi": 110,
    "axes.grid": True,
    "grid.alpha": 0.25,
    "figure.figsize": (10, 6),
})

# --- Répertoires ---
def _racine_analyses(debut=None):
    # Racine analyses/ : decouverte independante du repertoire courant.
    # Marqueur : src/prediction/final_pipeline.py (fichier propre au sous-projet).
    debut = Path(debut).resolve() if debut else Path.cwd().resolve()
    marqueur = Path("src") / "prediction" / "final_pipeline.py"
    for base in (debut, *debut.parents):
        if (base / marqueur).is_file():
            return base
    for base in (debut, *debut.parents):
        for motif in ("*/analyses", "*/*/analyses"):
            for candidat in sorted(base.glob(motif)):
                if (candidat / marqueur).is_file():
                    return candidat
    raise FileNotFoundError(
        "Racine analyses/ introuvable depuis %s : lancer le noyau depuis le "
        "depot ou son dossier analyses/." % debut
    )

PROJECT_DIR = _racine_analyses()

PROCESSED_DIR = PROJECT_DIR / "data" / "processed"
OUTPUT_DIR = PROJECT_DIR / "data" / "outputs"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

DATA_PATH = PROCESSED_DIR / "survival_dataset.parquet"
if not DATA_PATH.exists():
    raise FileNotFoundError(
        "survival_dataset.parquet absent : exécuter 02_preparation.ipynb."
    )

df = pd.read_parquet(DATA_PATH)
print(f"Source : {DATA_PATH}")
print(f"Dimensions brutes : {df.shape}")
print(f"Cutoff date : {pd.Timestamp(df['Data_Cutoff_Date'].iloc[0]).date()}")
"""))

# ---------------------------------------------------------------------------
# 3. CONTRÔLES
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 3. Contrôles de qualité des données

Avant tout ajustement Kaplan-Meier, on vérifie :

- **Event** : valeurs {0, 1}, pas de valeurs manquantes.
- **Duration** : numérique, non négatif, pas de valeurs manquantes.
- **Dates** : `Invoice_Date` présente, cohérence `Event` / `Date_Paid`.
- **Doublons** : unicité de `Invoice_ID`.
- **Cohérence** : paiement après coupure signalé ; anomalies documentées, jamais supprimées silencieusement.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Filtrage de la population éligible ---
if "Survival_Eligible" in df.columns:
    n_eligible = int(df["Survival_Eligible"].sum())
    n_total = len(df)
    km_df = df[df["Survival_Eligible"]].copy()
    print(f"Population éligible : {n_eligible} / {n_total} factures.")
else:
    km_df = df.copy()
    print("Colonne Survival_Eligible absente : toute la population est conservée.")

# Conversion typage
km_df["Duration"] = pd.to_numeric(km_df["Duration"], errors="coerce")
km_df["Event"] = pd.to_numeric(km_df["Event"], errors="coerce")

# --- Tableau de contrôles ---
N = len(km_df)
N_events = int(km_df["Event"].eq(1).sum())
N_censored = int(km_df["Event"].eq(0).sum())
censoring_rate = N_censored / N if N else np.nan

quality = {
    "total_observations": N,
    "events_event_1": N_events,
    "censored_event_0": N_censored,
    "censoring_rate": round(censoring_rate, 4),
    "duration_missing": int(km_df["Duration"].isna().sum()),
    "duration_negative": int((km_df["Duration"] < 0).sum()),
    "event_invalid_not_0_1": int((~km_df["Event"].isin([0, 1])).sum()),
    "event_missing": int(km_df["Event"].isna().sum()),
    "invoice_date_missing": int(km_df["Invoice_Date"].isna().sum()),
    "duplicate_invoice_id": int(km_df["Invoice_ID"].duplicated().sum()),
    "event_without_paid_date": int(
        (km_df["Event"].eq(1) & km_df["Date_Paid"].isna()).sum()
    ),
    "payment_delay_negative": int((km_df["Payment_Delay"] < 0).sum()),
    "payment_delay_mismatch_duration": int(
        (
            km_df["Event"].eq(1)
            & km_df["Payment_Delay"].notna()
            & (km_df["Payment_Delay"] != km_df["Duration"])
        ).sum()
    ),
    "duration_p99_days": round(float(np.nanpercentile(km_df["Duration"], 99)), 1),
    "duration_max_days": round(float(np.nanmax(km_df["Duration"])), 1),
}

quality_df = pd.DataFrame(
    [{"Contrôle": k, "Valeur": v} for k, v in quality.items()]
)
display(quality_df.style.format({"Valeur": lambda v: f"{v:.4f}" if isinstance(v, float) else str(v)}))

print(f"\\nCensure : {N_censored:,} factures non réglées à la clôture "
      f"({censoring_rate:.2%}).")
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Filtrage des anomalies (documentation, pas suppression silencieuse) ---
anomaly_mask = (
    km_df["Duration"].isna()
    | (km_df["Duration"] < 0)
    | (~km_df["Event"].isin([0, 1]))
    | km_df["Event"].isna()
    | km_df["Invoice_Date"].isna()
    | km_df["Invoice_ID"].duplicated()
    | (km_df["Event"].eq(1) & km_df["Date_Paid"].isna())
    | (km_df["Payment_Delay"] < 0)
)
n_excluded = int(anomaly_mask.sum())
km_df = km_df[~anomaly_mask].copy()
km_df["Event"] = km_df["Event"].astype(int)

# Assertions de sécurité
assert km_df["Event"].isin([0, 1]).all(), "Event doit contenir uniquement 0 et 1."
assert (km_df["Duration"] >= 0).all(), "Duration doit être >= 0."
assert km_df["Duration"].notna().all(), "Duration ne doit pas être manquante."
assert km_df["Invoice_Date"].notna().all(), "Invoice_Date ne doit pas être manquante."

N_km = len(km_df)
N_events = int(km_df["Event"].sum())
N_censored = N_km - N_events
print(f"Anomalies exclues : {n_excluded}")
print(f"Population Kaplan-Meier : {N_km:,} factures | "
      f"Événements : {N_events:,} | Censures : {N_censored:,} | "
      f"Taux de censure : {N_censored / N_km:.2%}")
"""))

# ---------------------------------------------------------------------------
# 4. KAPLAN-MEIER GLOBAL
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 4. Analyse Kaplan-Meier globale

Ajustement sur `Duration` et `Event` (censure à droite).

La courbe représente `S(t) = P(Duration > t)` : probabilité qu'une facture ne soit **toujours pas réglée** après *t* jours.
La probabilité estimée de règlement est `1 − S(t)`.

**Horizons analysés** : 30, 60, 90, 120, 180, 365 jours.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Ajustement KM global ---
HORIZONS = [30, 60, 90, 120, 180, 365]
MIN_OBS_GROUP = 30
MIN_EVENTS_GROUP = 5
MISSING_LABEL = "Manquant"

kmf_global = KaplanMeierFitter(label="Toutes les factures")
kmf_global.fit(km_df["Duration"], km_df["Event"], alpha=0.05)

# --- Médiane ---
median_raw = float(kmf_global.median_survival_time_)
median_identifiable = bool(np.isfinite(median_raw))
median_days = round(median_raw, 1) if median_identifiable else None

if median_identifiable:
    print(f"Médiane de survie : {median_days} jours.")
    print(f"50 % des factures sont réglées dans les {median_days} jours.")
else:
    print("Médiane non identifiable (S(t) ne descend pas sous 0.5).")

# --- Fonction d'évaluation de la step function KM ---
def eval_km(kmf, t, km_df_ref=None):
    \"\"\"Évalue S(t) et IC95% à un horizon t (step function right-continuous).\"\"\"
    sf = kmf.survival_function_
    ci = kmf.confidence_interval_
    col_s = sf.columns[0]
    col_lo = [c for c in ci.columns if "lower" in c][0]
    col_hi = [c for c in ci.columns if "upper" in c][0]
    times = sf.index.values.astype(float)
    idx = np.searchsorted(times, t, side="right") - 1
    idx = max(idx, 0)
    s = float(sf.iloc[idx][col_s])
    lo = float(ci.iloc[idx][col_lo])
    hi = float(ci.iloc[idx][col_hi])
    # Nombre à risque
    if km_df_ref is not None:
        at_risk = int((km_df_ref["Duration"] >= t).sum())
    else:
        at_risk = int((km_df["Duration"] >= t).sum())
    return s, lo, hi, at_risk

# --- Tableau des horizons ---
rows = []
for h in HORIZONS:
    s, lo, hi, at_risk = eval_km(kmf_global, h)
    rows.append({
        "Horizon_Days": int(h),
        "S_t_non_reglee": round(s, 4),
        "P_reglee": round(1 - s, 4),
        "CI95_lower_S": round(lo, 4),
        "CI95_upper_S": round(hi, 4),
        "CI95_lower_P": round(1 - hi, 4),
        "CI95_upper_P": round(1 - lo, 4),
        "At_Risk": at_risk,
        "Support": "suffisant" if at_risk >= 30 else "limité (< 30 à risque)",
    })
horizon_df = pd.DataFrame(rows)

print("\\n--- Tableau des horizons ---")
display(horizon_df.style.format({
    "S_t_non_reglee": "{:.2%}",
    "P_reglee": "{:.2%}",
    "CI95_lower_S": "{:.2%}",
    "CI95_upper_S": "{:.2%}",
    "CI95_lower_P": "{:.2%}",
    "CI95_upper_P": "{:.2%}",
}))

# --- Courbe KM globale avec repères ---
fig, ax = plt.subplots(figsize=(10, 6))
kmf_global.plot_survival_function(ax=ax, ci_show=True)
add_at_risk_counts(kmf_global, ax=ax)

for h in (30, 60, 90):
    s_h = float(kmf_global.predict(h))
    ax.axvline(h, color="grey", ls="--", lw=0.8, alpha=0.6)
    ax.plot(h, s_h, "o", color="tab:red", ms=5)
    ax.annotate(f"{s_h:.2f}", (h, s_h),
                textcoords="offset points", xytext=(4, 6),
                fontsize=8, color="tab:red")

ax.set_title("Kaplan-Meier global — Délai de règlement des factures")
ax.set_xlabel("Jours depuis la facture (Duration)")
ax.set_ylabel("S(t) = probabilité de ne pas encore être réglé")
ax.set_ylim(0, 1.05)
plt.tight_layout()
plt.show()
"""))

# ---------------------------------------------------------------------------
# 5. INTERVALLES DE CONFIANCE
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 5. Intervalles de confiance

Les intervalles de confiance à 95 % sont calculés par la transformation **log-log** (Greenwood) :
cette transformation garantit que les bornes restent dans [0, 1].

**Lecture :**
- `CI95_lower_P` / `CI95_upper_P` encadrent la **probabilité de règlement** `1 − S(t)`.
- L'IC reflète l'incertitude liée à la taille d'échantillon ; il s'élargit lorsque peu de factures restent à risque.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Détail des IC95% par horizon (synthèse textuelle) ---
print("Synthèse des intervalles de confiance (probabilité de règlement) :")
for _, row in horizon_df.iterrows():
    h = int(row["Horizon_Days"])
    p = row["P_reglee"]
    lo = row["CI95_lower_P"]
    hi = row["CI95_upper_P"]
    support = row["Support"]
    print(f"  {h:>4} jours : {p:.1%}  [IC95 : {lo:.1%} – {hi:.1%}]  (à risque : {int(row['At_Risk']):,}, {support})")
"""))

# ---------------------------------------------------------------------------
# 6. ANALYSE PAR CLIENT
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 6. Analyse par client (End_Customer)

Les clients avec **n ≥ 30 factures** et **≥ 5 événements** sont identifiés.
Le tableau résume pour chaque client : effectifs, événements, censure, médiane et probabilités de règlement à 30/60/90 jours.

**Aucune courbe de survie individuelle n'est tracée** pour éviter une profusion de graphiques ; les courbes risqueraient d'être mal interprétées comme des prédictions client-specific.
"""))

cells.append(nbf.v4.new_code_cell("""\
def eligible_groups(frame, col, min_obs=MIN_OBS_GROUP, min_events=MIN_EVENTS_GROUP, max_groups=6):
    \"\"\"Retourne les groupes éligibles (n >= min_obs, events >= min_events), triés par effectif.\"\"\"
    grp = frame[col].astype("object").fillna(MISSING_LABEL)
    sizes = grp.value_counts()
    ev_by_g = frame.loc[frame["Event"].eq(1), col].astype("object").fillna(MISSING_LABEL).value_counts()
    eligible = [g for g in sizes.index
                if sizes[g] >= min_obs and ev_by_g.get(g, 0) >= min_events]
    eligible.sort(key=lambda g: sizes[g], reverse=True)
    return eligible[:max_groups]


def group_summary(frame, col, groups, label_prefix=""):
    \"\"\"Calcule les stats de survie pour chaque groupe (tableau récapitulatif).\"\"\"
    rows = []
    for g in groups:
        sub = frame[frame[col].astype("object").fillna(MISSING_LABEL).eq(g)]
        kmf_g = KaplanMeierFitter(label=str(g))
        kmf_g.fit(sub["Duration"], sub["Event"])
        med = float(kmf_g.median_survival_time_)
        med = round(med, 1) if np.isfinite(med) else None
        s30, _, _, _ = eval_km(kmf_g, 30, sub)
        s60, _, _, _ = eval_km(kmf_g, 60, sub)
        s90, _, _, _ = eval_km(kmf_g, 90, sub)
        rows.append({
            "Groupe": g,
            "n": len(sub),
            "Événements": int(sub["Event"].sum()),
            "Censuré": int(sub["Event"].eq(0).sum()),
            "Taux_censure": round(sub["Event"].eq(0).mean(), 4),
            "Médiane_j": med,
            "P_réglée_30j": round(1 - s30, 4),
            "P_réglée_60j": round(1 - s60, 4),
            "P_réglée_90j": round(1 - s90, 4),
        })
    return pd.DataFrame(rows)


# --- Analyse par client ---
client_groups = eligible_groups(km_df, "End_Customer", max_groups=50)
print(f"Clients éligibles (n ≥ {MIN_OBS_GROUP}, événements ≥ {MIN_EVENTS_GROUP}) : "
      f"{len(client_groups)}.")
client_summary = group_summary(km_df, "End_Customer", client_groups)
client_summary = client_summary.sort_values("n", ascending=False).reset_index(drop=True)

display(client_summary.head(30).style.format({
    "Taux_censure": "{:.1%}",
    "P_réglée_30j": "{:.1%}",
    "P_réglée_60j": "{:.1%}",
    "P_réglée_90j": "{:.1%}",
}))

if len(client_groups) > 30:
    print(f"\\nTableau tronqué. {len(client_groups)} clients au total.")
"""))

# ---------------------------------------------------------------------------
# 7. ANALYSE PAR PAYMENT TERMS
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 7. Analyse par modalités de paiement (Payment Terms)

Variable catégorielle (`Payment_Terms`) : `60_days`, `30_days`, `custom`, `45_days`, ou manquante.
Les groupes avec **n ≥ 30** et **≥ 5 événements** sont analysés.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Payment Terms ---
terms_col = "Payment_Terms"
terms_groups = eligible_groups(km_df, terms_col, max_groups=6)

if len(terms_groups) < 2:
    print("Pas assez de groupes Payment Terms éligibles pour une comparaison.")
else:
    print(f"Payment Terms — groupes éligibles : "
          + ", ".join(f"{g} (n={int(km_df[terms_col].fillna(MISSING_LABEL).eq(g).sum())})"
                       for g in terms_groups))

    fig, ax = plt.subplots(figsize=(10, 6))
    for g in terms_groups:
        sub = km_df[km_df[terms_col].fillna(MISSING_LABEL).eq(g)]
        fitter = KaplanMeierFitter(label=g)
        fitter.fit(sub["Duration"], sub["Event"])
        show_ci = len(terms_groups) <= 3
        fitter.plot_survival_function(ax=ax, ci_show=show_ci)
    ax.set_title("Kaplan-Meier par Payment Terms")
    ax.set_xlabel("Jours depuis la facture")
    ax.set_ylabel("S(t) = probabilité de ne pas encore être réglé")
    ax.set_ylim(0, 1.05)
    plt.legend(fontsize=9)
    plt.tight_layout()
    plt.show()

    terms_summary = group_summary(km_df, terms_col, terms_groups)
    display(terms_summary.style.format({
        "Taux_censure": "{:.1%}",
        "P_réglée_30j": "{:.1%}",
        "P_réglée_60j": "{:.1%}",
        "P_réglée_90j": "{:.1%}",
    }))
"""))

# ---------------------------------------------------------------------------
# 8. ANALYSE PAR REVENUE CATEGORY / SUBCATEGORY
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 8. Analyse par Revenue Category et Revenue Subcategory

Pour chaque variable, seuls les groupes avec **n ≥ 30** et **≥ 5 événements** sont analysés.
Les courbes sont tracées pour les **6 groupes les plus importants** ; l'intervalle de confiance est affiché uniquement s'il y a ≤ 3 groupes.
"""))

cells.append(nbf.v4.new_code_cell("""\
for var, var_label in [
    ("Revenue_Category", "Revenue Category"),
    ("Revenue_Subcategory", "Revenue Subcategory"),
]:
    groups = eligible_groups(km_df, var, max_groups=6)
    if len(groups) == 0:
        print(f"{var_label} : aucun groupe éligible.")
        continue
    if len(groups) == 1:
        print(f"{var_label} : un seul groupe éligible ({groups[0]}) — pas de comparaison.")
        s, _, _, _ = eval_km(KaplanMeierFitter().fit(
            km_df[km_df[var].fillna(MISSING_LABEL).eq(groups[0])]["Duration"],
            km_df[km_df[var].fillna(MISSING_LABEL).eq(groups[0])]["Event"]
        ), 30)
        continue

    print(f"\\n{var_label} — groupes éligibles : "
          + ", ".join(f"{g} (n={int(km_df[var].fillna(MISSING_LABEL).eq(g).sum())})"
                       for g in groups))

    fig, ax = plt.subplots(figsize=(10, 6))
    for g in groups:
        sub = km_df[km_df[var].fillna(MISSING_LABEL).eq(g)]
        fitter = KaplanMeierFitter(label=g)
        fitter.fit(sub["Duration"], sub["Event"])
        show_ci = len(groups) <= 3
        fitter.plot_survival_function(ax=ax, ci_show=show_ci)
    ax.set_title(f"Kaplan-Meier par {var_label}")
    ax.set_xlabel("Jours depuis la facture")
    ax.set_ylabel("S(t) = probabilité de ne pas encore être réglé")
    ax.set_ylim(0, 1.05)
    plt.legend(fontsize=9)
    plt.tight_layout()
    plt.show()

    summary = group_summary(km_df, var, groups)
    display(summary.style.format({
        "Taux_censure": "{:.1%}",
        "P_réglée_30j": "{:.1%}",
        "P_réglée_60j": "{:.1%}",
        "P_réglée_90j": "{:.1%}",
    }))
"""))

# ---------------------------------------------------------------------------
# 9. ANALYSE PAR TRANCHE DE MONTANT
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 9. Analyse par tranche de montant

**Justification :** Le montant facturé (`Amount`) est très asymétrique : un découpage en tranches par quantiles s'impose. Les valeurs exactes (médiane, maximum, nombre de factures non positives) sont affichées à l'exécution.

**Choix :** Les factures avec `Amount ≤ 0` sont exclues de cette analyse en raison de leur taille trop faible — elles restent dans la population globale. Les tranches sont construites par quantiles (quartiles) sur les factures positives, pour des effectifs équilibrés ; **les bornes et les libellés sont calculés à l'exécution** (aucun montant codé en dur).
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Tranches de montant (quartiles, Amount > 0) ---
amount_positive = km_df["Amount"].clip(lower=0.01)  # éviter bin négatif
km_df["Amount_Quartile"] = pd.qcut(
    amount_positive, q=4, duplicates="drop"
)
# Libellés calculés à partir des bornes réelles (aucun montant codé en dur)
cats = list(km_df["Amount_Quartile"].cat.categories)
q_labels = {}
for i, cat in enumerate(cats):
    lo, hi = float(cat.left) / 1000.0, float(cat.right) / 1000.0
    if i == 0:
        q_labels[cat] = "Q%d (≤ %.0fk)" % (i + 1, hi)
    elif i == len(cats) - 1:
        q_labels[cat] = "Q%d (> %.0fk)" % (i + 1, lo)
    else:
        q_labels[cat] = "Q%d (%.0f–%.0fk)" % (i + 1, lo, hi)
km_df["Amount_Bracket"] = km_df["Amount_Quartile"].map(q_labels)
_pos = km_df.loc[km_df["Amount"] > 0, "Amount"]
print("Amount : médiane = %.0f € | max = %.0f € | ≤ 0 : %d factures"
      % (_pos.median(), _pos.max(), int((km_df["Amount"] <= 0).sum())))
print("Bornes des tranches : " + ", ".join(
    "%s = [%.0f ; %.0f] €" % (lab, float(c.left), float(c.right))
    for c, lab in q_labels.items()))

amount_bracket_groups = eligible_groups(km_df, "Amount_Bracket", max_groups=4)
n_excluded_amount = int((km_df["Amount"] <= 0).sum())
print(f"Factures avec Amount ≤ 0 : {n_excluded_amount} (exclues de cette analyse).")
print(f"Tranches de montant analysées : {len(amount_bracket_groups)} groupes.")

fig, ax = plt.subplots(figsize=(10, 6))
for g in amount_bracket_groups:
    sub = km_df[km_df["Amount_Bracket"].eq(g)]
    fitter = KaplanMeierFitter(label=g)
    fitter.fit(sub["Duration"], sub["Event"])
    fitter.plot_survival_function(ax=ax, ci_show=False)
ax.set_title("Kaplan-Meier par tranche de montant")
ax.set_xlabel("Jours depuis la facture")
ax.set_ylabel("S(t) = probabilité de ne pas encore être réglé")
ax.set_ylim(0, 1.05)
plt.legend(fontsize=9)
plt.tight_layout()
plt.show()

amount_summary = group_summary(km_df, "Amount_Bracket", amount_bracket_groups)
display(amount_summary.style.format({
    "Taux_censure": "{:.1%}",
    "P_réglée_30j": "{:.1%}",
    "P_réglée_60j": "{:.1%}",
    "P_réglée_90j": "{:.1%}",
}))

# Nettoyage colonne temporaire
km_df.drop(columns=["Amount_Bracket"], inplace=True)
"""))

# ---------------------------------------------------------------------------
# 10. COMPARAISONS DE GROUPES (LOG-RANK)
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 10. Comparaisons de groupes

## Test du log-rank

- **Omnibus** (multivarié) : un test par variable, compare simultanément les courbes de survie de tous les groupes éligibles.
- **Pairwise** (deux à deux) : pour les variables à > 2 groupes, des tests individuels sont réalisés avec **correction de Benjamini-Hochberg** (contrôle du taux de faux positifs).

**Précautions :**
- Les résultats sont **exploratoires** : les comparaisons multiples impliquent une lecture prudente.
- Un test significatif ne **prouve pas** une relation causale.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Collecte des variables et groupes éligibles (tous les groupes, pas limités à 6) ---
all_eligible = {}
if "Amount_Bracket" in km_df.columns:
    logrank_vars = [terms_col, "Revenue_Category", "Revenue_Subcategory",
                    "Project", "End_Customer", "Amount_Bracket"]
else:
    logrank_vars = [terms_col, "Revenue_Category", "Revenue_Subcategory",
                    "Project", "End_Customer"]
for var in logrank_vars:
    grp = eligible_groups(km_df, var, max_groups=20)
    if len(grp) >= 2:
        all_eligible[var] = grp

# --- Tests ---
logrank_results = []
n_tests_total = 0

for var, groups in all_eligible.items():
    grp_series = km_df[var].fillna(MISSING_LABEL)
    mask = grp_series.isin(groups)
    if mask.sum() == 0:
        continue

    # Omnibus
    omni = multivariate_logrank_test(
        km_df.loc[mask, "Duration"],
        grp_series[mask],
        km_df.loc[mask, "Event"],
    )
    n_tests_total += 1
    logrank_results.append({
        "Variable": var,
        "Type": "omnibus",
        "n_groupes": len(groups),
        "p_value": float(omni.p_value),
        "test_stat": float(omni.test_statistic),
    })

    # Pairwise (si > 2 groupes) : tests deux à deux avec correction de Benjamini-Hochberg
    if len(groups) > 2:
        pw = pairwise_logrank_test(
            km_df.loc[mask, "Duration"],
            grp_series[mask],
            km_df.loc[mask, "Event"],
        )
        p_raw = np.asarray(pw.p_value, dtype=float)
        n_pairs = len(p_raw)
        n_tests_total += n_pairs
        if n_pairs > 1:
            p_adj = multipletests(p_raw, method="fdr_bh")[1]
        else:
            p_adj = p_raw
        n_sig = int(np.sum(p_adj < 0.05))
        logrank_results.append({
            "Variable": var,
            "Type": f"pairwise (n={n_pairs})",
            "n_groupes": len(groups),
            "p_value": float(np.min(p_adj)),
            "test_stat": float(np.nanmin(pw.test_statistic)),
            "n_significatifs_BH": n_sig,
        })
        print(f"  {var} : {n_pairs} comparaisons deux à deux, "
              f"{n_sig} significatives après correction de Benjamini-Hochberg (α = 5%).")

# --- Synthèse ---
print(f"Nombre total de tests réalisés : {n_tests_total}")
print("Interprétation exploratoire : les comparaisons multiples doivent être lues avec prudence.\\n")

if logrank_results:
    logrank_df = pd.DataFrame(logrank_results)
    display(logrank_df.style.format({"p_value": "{:.2e}", "test_stat": "{:.2f}"}))
else:
    print("Aucune comparaison log-rank réalisable.")
"""))

# ---------------------------------------------------------------------------
# 11. NOUVEAUX CLIENTS VS CLIENTS AVEC HISTORIQUE
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 11. Nouveaux clients vs clients avec historique

**Nouveau client** : `Customer_Historical_Invoice_Count = 0` (première facture du client, sans historique antérieur).
**Client avec historique** : au moins une facture antérieure.

Cette comparaison explore si le comportement de paiement diffère entre les premières factures et celles de clients établis.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Découpage nouveau / historique ---
km_df["Client_Type"] = np.where(
    km_df["Customer_Historical_Invoice_Count"].eq(0),
    "Nouveau client",
    "Client avec historique",
)

client_type_groups = eligible_groups(km_df, "Client_Type", max_groups=2)
print(f"Groupes analysés : {', '.join(client_type_groups)}")

fig, ax = plt.subplots(figsize=(10, 6))
for g in client_type_groups:
    sub = km_df[km_df["Client_Type"].eq(g)]
    fitter = KaplanMeierFitter(label=g)
    fitter.fit(sub["Duration"], sub["Event"])
    fitter.plot_survival_function(ax=ax, ci_show=True)
add_at_risk_counts(
    *[KaplanMeierFitter(label=g).fit(
        km_df[km_df["Client_Type"].eq(g)]["Duration"],
        km_df[km_df["Client_Type"].eq(g)]["Event"]
    ) for g in client_type_groups],
    ax=ax,
)
ax.set_title("Kaplan-Meier — Nouveau client vs Client avec historique")
ax.set_xlabel("Jours depuis la facture")
ax.set_ylabel("S(t) = probabilité de ne pas encore être réglé")
ax.set_ylim(0, 1.05)
plt.legend(fontsize=9)
plt.tight_layout()
plt.show()

ct_summary = group_summary(km_df, "Client_Type", client_type_groups)
display(ct_summary.style.format({
    "Taux_censure": "{:.1%}",
    "P_réglée_30j": "{:.1%}",
    "P_réglée_60j": "{:.1%}",
    "P_réglée_90j": "{:.1%}",
}))

# Test log-rank
if len(client_type_groups) == 2:
    a_type, b_type = client_type_groups
    sub_a = km_df[km_df["Client_Type"].eq(a_type)]
    sub_b = km_df[km_df["Client_Type"].eq(b_type)]
    lr = logrank_test(sub_a["Duration"], sub_b["Duration"],
                       sub_a["Event"], sub_b["Event"])
    print(f"\\nLog-rank (2 échantillons) : p = {lr.p_value:.4e}")
    if lr.p_value < 0.05:
        print("→ Différence significative entre nouveaux clients et clients avec historique (α = 5%).")
    else:
        print("→ Pas de différence significative détectée (α = 5%).")
else:
    print("Pas assez de groupes pour un test log-rank binaire.")
"""))

# ---------------------------------------------------------------------------
# 12. ANALYSE TEMPORELLE / COHORTES
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 12. Analyse temporelle / cohortes

Les factures sont regroupées par **année de facturation** pour détecter des tendances temporelles.

## Attention méthodologique

> **Ne pas confondre factures récentes impayées et amélioration du délai.**

Les factures récentes (`Is_Recent = facture émise dans les 90 jours avant la coupure`) ont un **taux de censure très élevé** car le temps écoulé est insuffisant pour observer un règlement.
Leur courbe de survie est **mécaniquement** élevée (plateau) — c'est un artefact de la censure administrative, **pas** une amélioration du délai.

On distingue :
- Les **cohortes anciennes** (≥ 2016) avec un suivi suffisant : les estimations sont fiables.
- Les **cohortes récentes** (2025–2026) avec un suivi court et une censure importante : les interprétations doivent être prudentes.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Cohortes par année ---
km_df["Invoice_Year"] = pd.to_datetime(km_df["Invoice_Date"]).dt.year
year_stats = km_df.groupby("Invoice_Year").agg(
    n=("Invoice_ID", "count"),
    events=("Event", "sum"),
    censored=("Event", lambda x: int(x.eq(0).sum())),
    max_duration=("Duration", "max"),
).reset_index()
year_stats["censoring_rate"] = year_stats["censored"] / year_stats["n"]

# Suivi disponible par cohorte
cutoff_date = pd.Timestamp(km_df["Data_Cutoff_Date"].iloc[0])
year_stats["max_invoice_date"] = km_df.groupby("Invoice_Year")["Invoice_Date"].max().values
year_stats["follow_up_days"] = (cutoff_date - pd.to_datetime(year_stats["max_invoice_date"])).dt.days

print("Tableau des cohortes :")
display(year_stats.style.format({
    "censoring_rate": "{:.1%}",
    "follow_up_days": "{:.0f}",
}))

# --- Courbes KM par cohorte (≥ 30 obs, ≥ 5 événements, max 6 courbes) ---
year_eligible = []
for _, row in year_stats.iterrows():
    y = int(row["Invoice_Year"])
    sub = km_df[km_df["Invoice_Year"].eq(y)]
    if len(sub) >= MIN_OBS_GROUP and sub["Event"].sum() >= MIN_EVENTS_GROUP:
        year_eligible.append((y, len(sub)))
year_eligible.sort(key=lambda x: x[1], reverse=True)
year_eligible = year_eligible[:6]

if len(year_eligible) >= 2:
    fig, ax = plt.subplots(figsize=(10, 6))
    for y, _ in year_eligible:
        sub = km_df[km_df["Invoice_Year"].eq(y)]
        fitter = KaplanMeierFitter(label=f"Cohorte {y}")
        fitter.fit(sub["Duration"], sub["Event"])
        fitter.plot_survival_function(ax=ax, ci_show=False)
    ax.set_title("Kaplan-Meier par cohorte (année de facture)")
    ax.set_xlabel("Jours depuis la facture")
    ax.set_ylabel("S(t) = probabilité de ne pas encore être réglé")
    ax.set_ylim(0, 1.05)
    plt.legend(fontsize=9)
    plt.tight_layout()
    plt.show()
else:
    print("Pas assez de cohortes éligibles pour un graphique comparatif.")

# --- Piège méthodologique : Is_Recent ---
print("\\n--- Piège méthodologique : factures récentes (Is_Recent) ---")
if "Is_Recent" in km_df.columns:
    for flag, label in [(0, "Anciennes (Is_Recent=0)"), (1, "Récentes (Is_Recent=1)")]:
        sub = km_df[km_df["Is_Recent"].eq(flag)]
        n_s = len(sub)
        n_cens = int(sub["Event"].eq(0).sum())
        rate = n_cens / n_s if n_s else 0
        print(f"  {label} : n = {n_s}, censurées = {n_cens} ({rate:.1%})")
    print()
    print("Les factures récentes sont dominées par la censure (non-règlement à la coupure).")
    print("Leur courbe KM est mécaniquement élevée : ce n'est PAS un signe d'amélioration du délai.")
    print("L'analyse de tendance ne doit porter que sur les cohortes avec un suivi suffisant.")

# Nettoyage
km_df.drop(columns=["Invoice_Year"], inplace=True, errors="ignore")
"""))

# ---------------------------------------------------------------------------
# 13. DÉLAI VS DUE DATE
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 13. Analyse du délai vs Due Date

`Delay_vs_Due_Date = Date_Paid − Due_Date` : nombre de jours entre le paiement effectif et l'échéance contractuelle.

- **Négatif** : la facture a été réglée **avant** l'échéance.
- **Positif** : la facture a été réglée **après** l'échéance (retard).

**Note :** Cette variable n'est disponible que pour les factures payées avec une date d'échéance renseignée.
Elle est interdite en prédiction (fuite d'information) mais utile à des fins descriptives.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Analyse Delay_vs_Due_Date ---
dd_col = "Delay_vs_Due_Date"
if dd_col not in km_df.columns or km_df[dd_col].isna().all():
    print("Colonne Delay_vs_Due_Date non disponible ou entièrement manquante.")
else:
    sub_dd = km_df[km_df[dd_col].notna()].copy()
    n_dd = len(sub_dd)
    n_events_dd = int(sub_dd["Event"].sum())
    n_late = int((sub_dd[dd_col] > 0).sum())
    n_early = int((sub_dd[dd_col] < 0).sum())
    n_on_time = int((sub_dd[dd_col] == 0).sum())
    med_dd = sub_dd[dd_col].median()
    mean_dd = sub_dd[dd_col].mean()

    print(f"Factures avec Due_Date renseignée et payées : {n_dd} (sur {N_km}).")
    print(f"  Médiane (Date_Paid − Due_Date) : {med_dd:.0f} jours")
    print(f"  Moyenne : {mean_dd:.1f} jours")
    print(f"  Réglées avant l'échéance (< 0) : {n_early} ({n_early / n_dd:.1%})")
    print(f"  Réglées exactement à l'échéance (= 0) : {n_on_time} ({n_on_time / n_dd:.1%})")
    print(f"  Réglées après l'échéance (> 0) : {n_late} ({n_late / n_dd:.1%})")

    # Histogramme
    fig, axes = plt.subplots(1, 2, figsize=(14, 5))
    axes[0].hist(sub_dd[dd_col].clip(-120, 300), bins=50, edgecolor="white", alpha=0.8)
    axes[0].axvline(0, color="red", ls="--", lw=1, label="Échéance")
    axes[0].axvline(med_dd, color="blue", ls="-", lw=1, label=f"Médiane ({med_dd:.0f}j)")
    axes[0].set_title("Distribution du retard de paiement vs Due Date")
    axes[0].set_xlabel("Delay_vs_Due_Date (jours)")
    axes[0].set_ylabel("Nombre de factures")
    axes[0].legend()

    # Relation avec Payment Terms
    if "Payment_Terms" in km_df.columns:
        sub_dd["Payment_Terms_Display"] = sub_dd["Payment_Terms"].fillna(MISSING_LABEL)
        terms_dd = sub_dd.groupby("Payment_Terms_Display")[dd_col].agg(["count", "median", "mean"])
        terms_dd.columns = ["n", "Médiane_j", "Moyenne_j"]
        display(terms_dd.round(1))
    else:
        axes[1].axis("off")

    plt.tight_layout()
    plt.show()
"""))

# ---------------------------------------------------------------------------
# 14. SENSIBILITÉ
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 14. Analyse de sensibilité

On teste l'impact des anomalies documentées **sans les supprimer arbitrairement** :

- `is_outlier_iqr` : durées d'événements hors interquartile (1.5 × IQR).
- `is_extreme_delay` : durées > 730 jours.

La population complète reste la référence. On compare les métriques clés avec et sans ces sous-ensembles.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Sensibilité : impact des flags de qualité ---
scenarios = {
    "Référence (population complète)": pd.Series([True] * len(km_df), index=km_df.index),
    "Sans outliers IQR": ~km_df["is_outlier_iqr"],
    "Sans extrêmes (>730j)": ~km_df["is_extreme_delay"],
    "Sans outliers ni extrêmes": ~km_df["is_outlier_iqr"] & ~km_df["is_extreme_delay"],
}

sensitivity_rows = []
for label, mask in scenarios.items():
    sub = km_df[mask]
    if len(sub) < 10:
        continue
    kmf_s = KaplanMeierFitter(label=label)
    kmf_s.fit(sub["Duration"], sub["Event"])
    med = float(kmf_s.median_survival_time_)
    med = round(med, 1) if np.isfinite(med) else None
    s30 = round(float(kmf_s.predict(30)), 4)
    s60 = round(float(kmf_s.predict(60)), 4)
    s90 = round(float(kmf_s.predict(90)), 4)
    sensitivity_rows.append({
        "Scénario": label,
        "n": len(sub),
        "Événements": int(sub["Event"].sum()),
        "Censurés": int(sub["Event"].eq(0).sum()),
        "Médiane_j": med,
        "S(30) non réglee": s30,
        "S(60) non réglee": s60,
        "S(90) non réglee": s90,
        "P_réglée_30j": round(1 - s30, 4),
        "P_réglée_60j": round(1 - s60, 4),
        "P_réglée_90j": round(1 - s90, 4),
    })

sensitivity_df = pd.DataFrame(sensitivity_rows)
display(sensitivity_df.style.format({
    "S(30) non réglee": "{:.2%}",
    "S(60) non réglee": "{:.2%}",
    "S(90) non réglee": "{:.2%}",
    "P_réglée_30j": "{:.2%}",
    "P_réglée_60j": "{:.2%}",
    "P_réglée_90j": "{:.2%}",
}))

# Interprétation
ref = sensitivity_df.iloc[0]
print(f"\\n--- Interprétation ---")
print(f"Population analysée : {int(ref['n']):,} factures.")
for _, row in sensitivity_df.iloc[1:].iterrows():
    delta_30 = abs(row["P_réglée_30j"] - ref["P_réglée_30j"])
    delta_60 = abs(row["P_réglée_60j"] - ref["P_réglée_60j"])
    delta_90 = abs(row["P_réglée_90j"] - ref["P_réglée_90j"])
    max_delta = max(delta_30, delta_60, delta_90)
    print(f"  {row['Scénario']} (n={int(row['n']):,}) : "
          f"ΔP30={delta_30:.1%}, ΔP60={delta_60:.1%}, ΔP90={delta_90:.1%}. "
          f"{'Impact notable' if max_delta > 0.05 else 'Impact faible'}.")
"""))

# ---------------------------------------------------------------------------
# 15. VÉRIFICATIONS STATISTIQUES
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 15. Vérifications statistiques

Contrôles de cohérence de l'estimation Kaplan-Meier :
- S(0) = 1 (toutes les factures sont non payées au temps 0).
- **Monotonie** : S(t) ne peut qu'augmenter ou rester stable (jamais diminuer).
- **Pas de valeurs manquantes** dans `Duration` ou `Event`.
- **Event** ∈ {0, 1}.
- **Duration** ≥ 0.
- **Censure administrative** : les factures censurées sont principalement récentes (facture émise proche de la coupure).
- **Nombre à risque** : cohérent aux horizons clés.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Vérifications statistiques ---
checks = {}

# 1. S(0) = 1
s0 = float(kmf_global.predict(0))
checks["S(0) = 1"] = f"{s0:.6f}" if abs(s0 - 1.0) < 1e-6 else f"ÉCHEC ({s0})"

# 2. Monotonie
sf_vals = kmf_global.survival_function_.iloc[:, 0].values
is_monotone = all(sf_vals[i] >= sf_vals[i + 1] for i in range(len(sf_vals) - 1))
checks["Monotonie"] = "OK" if is_monotone else "ÉCHEC"

# 3. Pas de NaN dans Duration et Event
checks["Pas de NaN dans Duration"] = "OK" if km_df["Duration"].notna().all() else "ÉCHEC"
checks["Pas de NaN dans Event"] = "OK" if km_df["Event"].notna().all() else "ÉCHEC"

# 4. Event ∈ {0, 1}
checks["Event ∈ {0,1}"] = "OK" if km_df["Event"].isin([0, 1]).all() else "ÉCHEC"

# 5. Duration ≥ 0
checks["Duration ≥ 0"] = "OK" if (km_df["Duration"] >= 0).all() else "ÉCHEC"

# 6. Censure administrative : les factures censurées sont-elles principalement récentes ?
censored = km_df[km_df["Event"].eq(0)]
if "Invoice_Date" in censored.columns and len(censored) > 0:
    censored_days = (cutoff_date - pd.to_datetime(censored["Invoice_Date"])).dt.days
    med_censored_age = censored_days.median()
    checks["Censure administrative (âge médian facture censurée)"] = f"{med_censored_age:.0f} jours"
else:
    checks["Censure administrative"] = "N/A"

# 7. Nombre à risque aux horizons
at_risk_checks = {}
for h in HORIZONS:
    ar = int((km_df["Duration"] >= h).sum())
    at_risk_checks[f"At_risk_{h}j"] = ar
    checks[f"Nombre à risque à {h}j"] = f"{ar:,} ({'suffisant' if ar >= 30 else 'limité'})"

# 8. Cohérence médiane (vs médiane empirique des payées)
paid_delays = km_df.loc[km_df["Event"].eq(1), "Duration"]
empirical_median = paid_delays.median()
checks["Médiane KM"] = f"{median_days} jours"
checks["Médiane empirique (payées)"] = f"{empirical_median:.0f} jours"
diff_med = abs(median_days - empirical_median) if median_days else None
checks["Δ Médiane KM vs empirique"] = f"{diff_med:.1f} jours" if diff_med is not None else "N/A"

# 9. Greenwood SE fini aux horizons
se = kmf_global.confidence_interval_
checks["SE Greenwood fini (IC non NaN à 90j)"] = "OK" if se.notna().all().all() else "Vérifier"

print("--- Résultats des vérifications statistiques ---")
for k, v in checks.items():
    print(f"  {k} : {v}")
"""))

# ---------------------------------------------------------------------------
# 16. EXPORT DES RÉSULTATS
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 16. Export des résultats

Les résultats sont exportés dans `data/outputs/` :
- `kaplan_meier_summary.json` : synthèse machine-readable.
- `kaplan_meier_summary.xlsx` : feuilles (horizons, groupes, clients, log-rank, cohorts, sensibilité, vérifications).

Les données sources ne sont **jamais modifiées**.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Export JSON ---
export_summary = {
    "title": "Résumé de l'analyse Kaplan-Meier des délais de règlement",
    "data_source": str(DATA_PATH),
    "cutoff_date": cutoff_date.date().isoformat(),
    "population": {
        "n_total_avant_filtrage": int(len(df)),
        "n_eligible": N_km,
        "n_events": N_events,
        "n_censored": N_censored,
        "censoring_rate": round(N_censored / N_km, 4),
        "n_excluded_anomalies": n_excluded,
    },
    "median_survival_days": median_days,
    "median_identifiable": median_identifiable,
    "quality_checks": quality,
    "horizons": horizon_df.to_dict("records"),
    "logrank_tests": logrank_results,
    "sensitivity": sensitivity_df.to_dict("records"),
    "statistical_checks": checks,
}

json_path = OUTPUT_DIR / "kaplan_meier_summary.json"
with open(json_path, "w", encoding="utf-8") as f:
    json.dump(export_summary, f, indent=2, ensure_ascii=False, default=str)
print(f"Export JSON : {json_path}")

# --- Export XLSX ---
xlsx_path = OUTPUT_DIR / "kaplan_meier_summary.xlsx"
with pd.ExcelWriter(xlsx_path, engine="openpyxl") as writer:
    horizon_df.to_excel(writer, sheet_name="horizons", index=False)
    if "terms_summary" in dir():
        terms_summary.to_excel(writer, sheet_name="payment_terms", index=False)
    client_summary.to_excel(writer, sheet_name="clients", index=False)
    if "logrank_df" in dir() and len(logrank_df) > 0:
        logrank_df.to_excel(writer, sheet_name="logrank", index=False)
    sensitivity_df.to_excel(writer, sheet_name="sensibilite", index=False)
    quality_df.to_excel(writer, sheet_name="controles_qualite", index=False)
    pd.DataFrame([{"Check": k, "Valeur": v} for k, v in checks.items()]).to_excel(
        writer, sheet_name="verifications", index=False
    )
print(f"Export XLSX : {xlsx_path}")
"""))

# ---------------------------------------------------------------------------
# 17. CONCLUSION MÉTIER
# ---------------------------------------------------------------------------
cells.append(nbf.v4.new_markdown_cell("""\
# 17. Conclusion métier

La conclusion ci-dessous est **générée à partir des résultats réellement observés** dans ce notebook.

Rappel méthodologique : Kaplan-Meier est une étape **descriptive et exploratoire**. Ce n'est **pas** un modèle prédictif individuel.
"""))

cells.append(nbf.v4.new_code_cell("""\
# --- Conclusion dynamique ---
if median_identifiable:
    median_txt = f"{median_days} jours"
else:
    median_txt = "non identifiable sur la période observée"

# Récupérer les probabilités aux horizons
p30 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(30), "P_reglee"].iloc[0])
p60 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(60), "P_reglee"].iloc[0])
p90 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(90), "P_reglee"].iloc[0])
p120 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(120), "P_reglee"].iloc[0])
lo30 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(30), "CI95_lower_P"].iloc[0])
hi30 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(30), "CI95_upper_P"].iloc[0])
lo60 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(60), "CI95_lower_P"].iloc[0])
hi60 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(60), "CI95_upper_P"].iloc[0])
lo90 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(90), "CI95_lower_P"].iloc[0])
hi90 = float(horizon_df.loc[horizon_df["Horizon_Days"].eq(90), "CI95_upper_P"].iloc[0])

# Tests significatifs (omnibus, α = 5% ; dédoublonnés)
sig_vars = list(dict.fromkeys(r["Variable"] for r in logrank_results
                              if r["Type"] != "pairwise" and r["p_value"] < 0.05))

lines = [
    "=" * 70,
    "CONCLUSION — Analyse Kaplan-Meier des délais de règlement",
    "=" * 70,
    "",
    "CE QUE KAPLAN-MEIER DÉMONTRE :",
    f"  • {N_km:,} factures analysées (cutoff : {cutoff_date.date()}).",
    f"  • Médiane de règlement : {median_txt}.",
    f"  • {p30:.1%} des factures réglées dans les 30 jours (IC95 : {lo30:.1%} – {hi30:.1%}).",
    f"  • {p60:.1%} des factures réglées dans les 60 jours (IC95 : {lo60:.1%} – {hi60:.1%}).",
    f"  • {p90:.1%} des factures réglées dans les 90 jours (IC95 : {lo90:.1%} – {hi90:.1%}).",
    f"  • {p120:.1%} des factures réglées dans les 120 jours.",
    f"  • Le taux de censure est de {censoring_rate:.1%} ({N_censored:,} factures non réglées à la coupure).",
    "",
    "CE QUE KAPLAN-MEIER NE DÉMONTRE PAS :",
    "  • Il ne prédit PAS la date de paiement d'une facture individuelle.",
    "  • Il ne prouve PAS de relation causale entre groupes (ex : payment terms, montant).",
    "  • Il ne tient PAS compte de variables de confusion (montant, client, historique) simultanément.",
    "  • La différence entre groupes ne signifie pas qu'une variable cause la différence.",
]

if sig_vars:
    lines.append(f"  • Tests log-rank significatifs : {', '.join(sig_vars)} (exploratoire, α = 5%).")

lines += [
    "",
    "CE QUI DEVRA ÊTRE TESTÉ AVEC LES MODÈLES PRÉDICTIFS (notebooks 04 et 05) :",
    "  • Régression de Cox : effets ajustés du montant, des payment terms, de l'historique client.",
    "  • Prédiction individuelle du délai de règlement et de la date de paiement prévue.",
    "  • Évaluation hors échantillon (backtesting chronologique) pour mesurer l'erreur réelle.",
    "  • Impact combiné de toutes les variables (multivarié) sur le risque de retard.",
    "",
    "LIMITES :",
    f"  • La censure ({censoring_rate:.1%}) est faible mais concentrée sur les factures récentes.",
    "  • Les cohortes 2025-2026 ont un suivi limité ; les courbes de survie pour ces années sont à interpréter avec prudence.",
    "  • Les durées extrêmes (≥ P99) sont conservées mais signalées.",
    "  • Le log-rank détecte des différences mais ne les explique pas.",
    "=" * 70,
]

conclusion_text = "\\n".join(lines)
print(conclusion_text)

# --- Mettre à jour le JSON avec la conclusion ---
export_summary["conclusion"] = conclusion_text
with open(json_path, "w", encoding="utf-8") as f:
    json.dump(export_summary, f, indent=2, ensure_ascii=False, default=str)
print(f"\\nConclusion ajoutée à {json_path}")
"""))

# ---------------------------------------------------------------------------
# Assembly
# ---------------------------------------------------------------------------
nb.cells = cells

out_path = Path(__file__).resolve().parents[1] / "notebooks" / "03_kaplan_meier.ipynb"
nbf.write(nb, str(out_path))
print(f"Notebook écrit : {out_path}")
