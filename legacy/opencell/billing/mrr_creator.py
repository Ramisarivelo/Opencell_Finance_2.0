"""Saisie mensuelle du MRR et adaptation au moteur existant, sans accès Streamlit.

Une ligne représente un contrat, un scénario et un mois. Les mouvements sont
saisis en valeur absolue ; leur sens vient de leur colonne. Closing est calculé.
"""
from decimal import Decimal, InvalidOperation
from hashlib import sha256

import pandas as pd

MOVEMENTS = ("Opening", "Churn", "Downsell", "Upsell", "New")
IDENTITY = ("scenario", "end_customer", "project_code", "revenue_subcategory")
DETAILS = ("project_name", "deal_status", "billing_mode", "annual_renewal_date", "billing_start_date")
COLUMNS = (*IDENTITY, *DETAILS, "period", *MOVEMENTS)
SHEET_COLUMNS = (*IDENTITY, *DETAILS, "period", "source_block", "amount")


def empty_grid() -> pd.DataFrame:
    """Deux premières lignes modifiables, une par scénario obligatoire."""
    rows = []
    for scenario in ("BC", "MC"):
        row = {c: "" for c in (*IDENTITY, *DETAILS)}
        row.update(scenario=scenario, billing_mode="Monthly",
                   annual_renewal_date=None, billing_start_date=None,
                   period=pd.Timestamp.today().normalize().replace(day=1).date())
        row.update({c: 0.0 for c in MOVEMENTS})
        rows.append(row)
    return pd.DataFrame(rows, columns=COLUMNS)


def empty_sheet_grid(scenario: str) -> pd.DataFrame:
    """Grille affichée comme une feuille Excel : six mouvements par contrat."""
    rows = []
    for block in (*MOVEMENTS, "Closing"):
        row = {c: "" for c in (*IDENTITY, *DETAILS)}
        row.update(scenario=scenario, billing_mode="Monthly", period=pd.Timestamp.today().normalize().replace(day=1).date(),
                   source_block=block, amount=0.0)
        rows.append(row)
    frame = pd.DataFrame(rows, columns=SHEET_COLUMNS)
    # Streamlit DateColumn exige un dtype datetime éditable, y compris pour les
    # dates facultatives initialisées à vide.
    for column in ("period", "annual_renewal_date", "billing_start_date"):
        frame[column] = pd.to_datetime(frame[column])
    return frame


def _amount(value) -> Decimal:
    if pd.isna(value) or str(value).strip() == "":
        return Decimal(0)
    try:
        amount = Decimal(str(value).replace(" ", "").replace("\u00a0", "").replace(",", "."))
        if not amount.is_finite():
            raise InvalidOperation
        return abs(amount).quantize(Decimal("0.01"))
    except InvalidOperation as exc:
        raise ValueError("montant numérique fini attendu") from exc


def build_reader(frame: pd.DataFrame) -> dict:
    """Valide toute la saisie avant de reconstruire les six blocs alignés.

    Une clé contrat stable rapproche les mois, indépendamment de l'ordre de
    saisie. Aucun client ni aucune ligne incomplète n'est silencieusement ignoré.
    """
    # La grille utilisateur suit les feuilles Excel (une ligne par mouvement).
    # Le moteur travaille en format large ; le pivot est fait avant validation.
    long_duplicates = None
    if "source_block" in frame.columns and "amount" in frame.columns and not set(MOVEMENTS) <= set(frame.columns):
        identity = [*IDENTITY, *DETAILS, "period"]
        long_duplicates = frame.duplicated([*identity, "source_block"], keep=False)
        frame = (frame.copy()
                 .pivot_table(index=identity, columns="source_block", values="amount", aggfunc="sum", dropna=False)
                 .reset_index())
        for movement in MOVEMENTS:
            if movement not in frame:
                frame[movement] = 0.0
        if "Closing" not in frame:
            frame["Closing"] = 0.0
        frame = frame[[*IDENTITY, *DETAILS, "period", *MOVEMENTS, "Closing"]]
    errors, rows = [], []
    if long_duplicates is not None:
        for position in (long_duplicates[long_duplicates].index + 1):
            errors.append(dict(code="MANUAL_MRR_INVALID",
                               message=f"Ligne {position} : mouvement et mois en double.",
                               severity="ERROR", blocking=True, sheet="Saisie MRR", row=int(position)))
    def error(message, row=None):
        errors.append(dict(code="MANUAL_MRR_INVALID", message=message, severity="ERROR",
                           blocking=True, sheet="Saisie MRR", row=row))

    missing = set(COLUMNS) - set(frame.columns)
    if missing:
        error("Colonnes manquantes : " + ", ".join(sorted(missing)))
    else:
        for position, record in enumerate(frame.to_dict("records"), 1):
            row = dict(record, input_row=position)
            for col in (*IDENTITY, "project_name", "deal_status", "billing_mode"):
                row[col] = "" if pd.isna(row[col]) else str(row[col]).strip()
            row["scenario"] = row["scenario"].upper()
            for col in IDENTITY[1:]:
                if not row[col]:
                    error(f"Ligne {position} : {col} obligatoire.", position)
            if row["scenario"] not in ("BC", "MC", "WC"):
                error(f"Ligne {position} : scénario BC, MC ou WC attendu.", position)
            if row["billing_mode"] not in ("Monthly", "Annual", "Semi-annual", "Quarterly"):
                error(f"Ligne {position} : périodicité non reconnue.", position)
            for col in ("period", "annual_renewal_date", "billing_start_date"):
                try:
                    value = pd.to_datetime(row[col]) if str(row[col]).strip() else pd.NaT
                    if pd.isna(value):
                        if col == "period":
                            raise ValueError
                        row[col] = None
                    else:
                        row[col] = value.normalize().replace(day=1) if col == "period" else value.normalize()
                except (ValueError, TypeError):
                    error(f"Ligne {position} : date {col} invalide.", position)
            try:
                for col in MOVEMENTS:
                    row[col] = _amount(row[col])
                row["Churn"] *= -1
                row["Downsell"] *= -1
                row["Closing"] = sum((row[c] for c in MOVEMENTS), Decimal(0))
                if row["Closing"] < 0:
                    error(f"Ligne {position} : Closing négatif, vérifier les mouvements.", position)
            except ValueError as exc:
                error(f"Ligne {position} : {exc}.", position)
            rows.append(row)
    if not rows:
        error("Le MRR ne contient aucune ligne.")
    for scenario in ("BC", "MC"):
        if not any(r["scenario"] == scenario for r in rows):
            error(f"Le scénario obligatoire {scenario} est absent.")
    normalized = []
    if not errors:
        contracts = {}
        for row in rows:
            contracts.setdefault(tuple(row[c] for c in IDENTITY), []).append(row)
        for number, group in enumerate(contracts.values(), 1):
            group.sort(key=lambda r: r["period"])
            previous = None
            for row in group:
                if previous and row["period"] == previous["period"]:
                    error(f"Ligne {row['input_row']} : contrat et mois en double.", row["input_row"])
                elif previous and row["period"] != previous["period"] + pd.offsets.MonthBegin(1):
                    error(f"Ligne {row['input_row']} : mois manquant entre deux lignes du contrat.", row["input_row"])
                elif previous and row["Opening"] != previous["Closing"]:
                    error(f"Ligne {row['input_row']} : Opening différent du Closing du mois précédent.", row["input_row"])
                if any(row[c] != group[0][c] for c in DETAILS):
                    error(f"Ligne {row['input_row']} : paramètres du contrat différents selon les mois.", row["input_row"])
                for offset, role in enumerate((*MOVEMENTS, "Closing")):
                    source_row = number * 6 + offset
                    item = {c: row[c] for c in (*IDENTITY, *DETAILS, "period")}
                    item.update(revenue_category="Licensing", source_block=role,
                                amount=float(row[role]), amount_raw=str(row[role]),
                                source_sheet=f"Saisie {row['scenario']}", source_row=source_row,
                                source_id=f"manual:{number}:{role}:{row['period']:%Y-%m}",
                                source_cell=f"Ligne {row['input_row']} / {role}", source_column=role,
                                source_formula=None, period_raw=row["period"], line_number=number,
                                row_key=str(number), start_date=None)
                    normalized.append(item)
                previous = row
    digest = sha256(frame.to_json(date_format="iso").encode()).hexdigest()
    data = pd.DataFrame(normalized)
    warnings = []
    if not any(r["scenario"] == "WC" for r in rows):
        warnings.append(dict(code="MISSING_SCENARIO", message="Worst Case facultatif non renseigné.",
                             severity="WARNING", blocking=False))
    return dict(data=data, raw_data=rows, errors=errors, warnings=warnings,
                metadata=dict(format="manual", valid=not errors, source_sha256=digest,
                              scenarios=sorted({r['scenario'] for r in rows}), closing_month=None),
                recap=dict(available=False, scenarios={}))
