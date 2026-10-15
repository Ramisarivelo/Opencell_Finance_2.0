"""Formats d'affichage français partagés par toutes les pages."""
import pandas as pd


def fr_number(value, decimals=2):
    """Montant au format français : espace fine insécable et virgule décimale."""
    if value is None or pd.isna(value):
        return "—"
    text = f"{float(value):,.{decimals}f}"
    return text.replace(",", " ").replace(".", ",")


def fr_size(size):
    return f"{fr_number(size / 1024, 1)} Ko" if size < 1024 * 1024 else f"{fr_number(size / 1024 / 1024, 1)} Mo"


def plural(count, word, suffix="s"):
    return f"{fr_number(count, 0)} {word}{suffix if count > 1 else ''}"


def fr_month(value):
    """« 2026-08 » ou date -> « 08/2026 » ; chaîne vide si absent."""
    if value in (None, ""):
        return ""
    return pd.Timestamp(value).strftime("%m/%Y")
