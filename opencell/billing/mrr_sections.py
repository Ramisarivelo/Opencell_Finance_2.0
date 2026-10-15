"""Saisie par blocs : identités uniques, mois en colonnes, services séparés."""
from decimal import Decimal
from hashlib import sha256
from uuid import uuid4

import pandas as pd

from .mrr_creator import COLUMNS, DETAILS, IDENTITY, MOVEMENTS, build_reader, _amount

FIELDS = (*IDENTITY[1:], *DETAILS)
BLOCKS = (*MOVEMENTS, "Closing")


def new_scenario():
    return {"contracts": pd.DataFrame(columns=FIELDS), "services": pd.DataFrame(columns=FIELDS),
            "amounts": {block: pd.DataFrame() for block in (*MOVEMENTS, "Professional Services")}}


def add_line(state, services=False):
    key = "services" if services else "contracts"
    uid = uuid4().hex
    state[key] = state[key].reindex([*state[key].index, uid])
    state[key].loc[uid, "billing_mode"] = "Monthly"
    return uid


def amounts(state, block, months):
    key = "services" if block == "Professional Services" else "contracts"
    return state["amounts"][block].reindex(index=state[key].index, columns=months).fillna(0).astype(float)


def calculated_blocks(state, months):
    """Le premier Opening est saisi ; les suivants reprennent le Closing précédent."""
    blocks = {b: amounts(state, b, months) for b in MOVEMENTS}
    closing = blocks["Opening"].copy()
    for i, month in enumerate(months):
        if i:
            blocks["Opening"][month] = closing[months[i - 1]]
        closing[month] = blocks["Opening"][month] - blocks["Churn"][month] - blocks["Downsell"][month] + blocks["Upsell"][month] + blocks["New"][month]
        closing[month] = closing[month].round(2)
    blocks["Closing"] = closing
    return blocks


def populated(identity, values):
    """Ignore uniquement une ligne entièrement vierge et sans montant."""
    meaningful = [c for c in FIELDS if c != "billing_mode"]
    return any(pd.notna(identity[c]) and str(identity[c]).strip() for c in meaningful) or any(v != 0 for v in values)


def build_sections_reader(states, months):
    recurring, services = [], []
    amount_errors = []
    for scenario, state in states.items():
        for block in (*MOVEMENTS, "Professional Services"):
            values = amounts(state, block, months)
            if ((values < 0) | values.isin([float("inf"), float("-inf")])).any().any():
                amount_errors.append(dict(code="MANUAL_MRR_INVALID", message=f"{scenario} / {block} : montants positifs et finis attendus.",
                                          severity="ERROR", blocking=True, sheet=f"Saisie {scenario}"))
        blocks = calculated_blocks(state, months)
        for uid, identity in state["contracts"].iterrows():
            if not populated(identity, [blocks[b].loc[uid, m] for b in MOVEMENTS for m in months]):
                continue
            for month in months:
                recurring.append(dict(identity, scenario=scenario, period=month,
                                      **{b: blocks[b].loc[uid, month] for b in MOVEMENTS}))
        values = amounts(state, "Professional Services", months)
        for uid, identity in state["services"].iterrows():
            if populated(identity, values.loc[uid]):
                for month in months:
                    services.append(dict(identity, scenario=scenario, period=month, amount=values.loc[uid, month], uid=uid))
    reader = build_reader(pd.DataFrame(recurring, columns=COLUMNS))
    errors = reader["errors"]
    errors.extend(amount_errors)
    extra = []
    seen = set()
    for number, row in enumerate(services, 1):
        def error(message):
            errors.append(dict(code="MANUAL_SERVICE_INVALID", message=f"Services, ligne {number} : {message}",
                               severity="ERROR", blocking=True, sheet=f"Saisie {row['scenario']}", row=number))
        for field in IDENTITY[1:]:
            if pd.isna(row[field]) or not str(row[field]).strip():
                error(f"{field} obligatoire.")
        key = tuple(str(row[c]) for c in IDENTITY) + (row["period"],)
        if key in seen:
            error("client, projet, sous-catégorie et mois en double.")
        seen.add(key)
        try:
            value = _amount(row["amount"])
            if float(row["amount"]) < 0:
                raise ValueError("montant négatif non autorisé")
        except ValueError as exc:
            error(str(exc))
            value = Decimal(0)
        item = {c: (None if pd.isna(row[c]) else row[c].strip() if isinstance(row[c], str) else row[c])
                for c in (*IDENTITY, *DETAILS)}
        period = pd.Timestamp(row["period"])
        item.update(period=period, period_raw=period, revenue_category="Professional Services",
                    source_block="Professional Services", amount=float(value), amount_raw=str(value),
                    source_sheet=f"Saisie {row['scenario']}", source_row=number, source_column=row["period"],
                    source_id=f"manual:services:{row['scenario']}:{row['uid']}:{row['period']}",
                    source_cell=f"Services {number} / {row['period']}", source_formula=None,
                    row_key=row["uid"], line_number=number, start_date=None)
        extra.append(item)
    if extra:
        reader["data"] = pd.concat([reader["data"], pd.DataFrame(extra)], ignore_index=True)
    reader["metadata"].update(format="manual_sections", valid=not errors)
    reader["metadata"]["source_sha256"] = sha256(
        pd.DataFrame([*recurring, *services]).to_json(date_format="iso").encode()).hexdigest()
    return reader
