"""Scénarios du MRR : codes, libellés et correspondance configurable feuille -> scénario.

Le MRR final du directeur a deux scénarios (« Board - Forecast » = BC, « Sales - Funnel » = MC) ;
l'application accepte N scénarios. Une feuille est reconnue comme scénario par sa structure
(en-têtes « Billing frequency » et « Start date »), puis associée à un code par cette table, après
normalisation (casse, tirets, espaces ignorés). Les mêmes libellés servent à relire les blocs du
Summary (« BOARD CASE: Forecast » -> « board case »). Une feuille de scénario absente de la table
bloque la lecture : aucune affectation silencieuse. Pour ajouter un scénario, ajouter une entrée à
``SCENARIO_ALIASES`` (ou passer une autre table à ``load_mrr(scenario_sheets=...)``).
"""
from __future__ import annotations

import re
import unicodedata
from typing import Iterable

# Ordre d'affichage des codes connus ; tout autre code suit dans l'ordre alphabétique.
ORDER = ("BC", "MC", "WC")
# Libellés par défaut des scénarios du format v2 (les autres formats affichent le nom de la feuille).
DEFAULT_LABELS = {"BC": "Base case", "MC": "Mid case", "WC": "Worst case"}
# (libellé de feuille ou de bloc du Summary, code du scénario)
SCENARIO_ALIASES = (
    ("Board - Forecast", "BC"), ("Board case", "BC"),
    ("Sales - Funnel", "MC"), ("Sales Funnel", "MC"), ("Sales case", "MC"),
    ("SF", "MC"), ("BC", "BC"), ("Base case", "BC"), ("Mid case", "MC"),
    # MRR v6 livré avant la version finale.
    ("High - Sales", "BC"), ("Mid - Board", "MC"), ("Low - Cash", "WC"),
    # Libellés du Recap du format v2.
    ("Worst case", "WC"),
)


def normalize(text) -> str:
    """Libellé comparable : partie avant « : », sans casse, tirets ni espaces superflus."""
    value = unicodedata.normalize("NFKC", str(text or "")).replace("﻿", "").replace("​", "")
    value = value.split(":")[0].casefold()
    return re.sub(r"\s+", " ", re.sub(r"[-_]+", " ", value)).strip()


def alias_table(aliases: Iterable[tuple[str, str]] | None = None) -> dict[str, str]:
    """{libellé normalisé: code}, en refusant qu'un même libellé vise deux codes."""
    table = {}
    for label, code in (SCENARIO_ALIASES if aliases is None else aliases):
        key = normalize(label)
        if table.setdefault(key, code) != code:
            raise ValueError(f"Libellé de scénario ambigu : « {label} » vise {table[key]} et {code}.")
    return table


def scenario_for(label, table: dict[str, str] | None = None) -> str | None:
    """Code du scénario désigné par un nom de feuille ou un titre de bloc, sinon ``None``."""
    return (table if table is not None else alias_table()).get(normalize(label))


def ordered(codes: Iterable[str]) -> list[str]:
    """Codes distincts dans l'ordre d'affichage (BC, MC, WC, puis les autres)."""
    unique = set(codes)
    return [c for c in ORDER if c in unique] + sorted(unique - set(ORDER))


def present(result) -> list[str]:
    """Scénarios d'un résultat ``generate_forecast`` (ou ``forecast`` de session), dans l'ordre."""
    metadata = result.get("metadata") or {}
    if metadata.get("scenario_codes") is not None:
        return list(metadata["scenario_codes"])
    return ordered(key[len("forecast_"):].upper() for key in result if key.startswith("forecast_"))
