"""Schémas stables des saisies FAE, PCA, AAE, CCA et FNP."""
from __future__ import annotations
from collections.abc import Iterable
from datetime import date
from dataclasses import dataclass
import re
from typing import Any
import pandas as pd
FAE_COLUMNS = ("Client", "Libellé facture", "Montant HT", "Code analytique", "TVA %", "TVA", "TTC", "N° compte", "Date début", "Date fin", "Date facturation anticipée", "Raisons", "Actions")
CALCULATED_COLUMNS = ("TVA", "TTC")
REQUIRED_COLUMNS = ("Client", "Libellé facture", "Montant HT", "N° compte")
ACCOUNT_FAE_RECEIVABLE, ACCOUNT_FAE_VAT = "4181", "44587"
JOURNAL_CODE, PNL_CATEGORY = "SIT", "Destination P&L"
ALLOWED_REVENUE_ACCOUNTS = ("706",)
PIECE_LABEL_TEMPLATE = "FAE {month}"

AAE_COLUMNS = (
    "Client", "Libellé facture", "Montant HT", "Code analytique", "TVA %", "TVA", "TTC",
    "N° compte", "Date début", "Date fin", "Raisons", "Actions",
)
AAE_CALCULATED_COLUMNS = ("TVA", "TTC")
AAE_TECHNICAL_COLUMNS = ("Source", "Ligne fichier", "Statut")
AAE_ALL_COLUMNS = AAE_COLUMNS + AAE_TECHNICAL_COLUMNS
AAE_JOURNAL_CODE = "SI"
AAE_PNL_CATEGORY = "PL"
ACCOUNT_AAE_RECEIVABLE, ACCOUNT_AAE_VAT = "419800", "445871"
ALLOWED_AAE_REVENUE_ACCOUNTS = ("706", "7069")
AAE_PIECE_LABEL_TEMPLATE = "AAE {month}"
AAE_CLIENT_PREFIX_LENGTH = 12
AAE_LABEL_SEPARATOR = " - "
AAE_EXCEL_LABEL_SEPARATOR = " -  "

# Schéma CCA côté achats. Les champs calculés restent dans la grille pour la
# traçabilité, mais seront toujours recalculés par ``cca.py`` (tâche 3).
CCA_COLUMNS = (
    "Date facture", "Fournisseur", "Date début", "Date fin", "N° compte",
    "Montant HT", "Analytique", "Jours période", "Jours restants", "Prorata",
    "CCA", "Charge de l'exercice", "CCA forcé", "Note",
)
CCA_CALCULATED_COLUMNS = (
    "Jours période", "Jours restants", "Prorata", "CCA", "Charge de l'exercice",
)
CCA_TECHNICAL_COLUMNS = ("Source", "Ligne fichier", "Statut")
CCA_ALL_COLUMNS = CCA_COLUMNS + CCA_TECHNICAL_COLUMNS
CCA_ACCOUNT = "486"
CCA_JOURNAL_CODE = "SIT"
CCA_PNL_CATEGORY = "Destination P&L"
CCA_PIECE_LABEL_TEMPLATE = "CCA {month}"
CCA_EXPENSE_ACCOUNT_PATTERN = r"^6\d{2,5}$"
CCA_LONG_PERIOD_DAYS = 730
CCA_MIN_INVOICE_DATE = date(2000, 1, 1)
CCA_FORCE_ENABLED = True
CCA_REJECT_NEGATIVE_HT = True

# Schéma FNP (factures non parvenues). Les colonnes calculées restent dans la
# grille pour assurer la traçabilité, mais seront toujours recalculées par le
# moteur FNP. ``N° compte`` et ``Calcul HT`` sont textuels afin de préserver
# les zéros significatifs et les expressions saisies par l'utilisateur.
FNP_COLUMNS = (
    "Description", "N° compte", "Code analytique", "Calcul HT", "Montant HT",
    "Taux TVA (%)", "TVA forcée", "TVA", "TTC", "Note",
)
FNP_CALCULATED_COLUMNS = ("TVA", "TTC")
FNP_TECHNICAL_COLUMNS = ("Source", "Ligne fichier", "Statut")
FNP_ALL_COLUMNS = FNP_COLUMNS + FNP_TECHNICAL_COLUMNS
FNP_ACCOUNT_PATTERN = r"^6\d{2,5}$"
FNP_FORBIDDEN_ACCOUNTS = frozenset(("4081", "445860"))
FNP_COMMON_VAT_RATES = (0, 2.1, 5.5, 10, 20)
FNP_LINE_TOLERANCE = 0.01
FNP_TOTAL_TOLERANCE = 0.05
FNP_DEBT_ACCOUNT = "4081"
FNP_VAT_ACCOUNT = "445860"
FNP_JOURNAL_CODE = "SIT"
FNP_PNL_CATEGORY = "Destination P&L"
FNP_PIECE_LABEL_TEMPLATE = "FNP {month}"
FNP_VAT_LABEL = "TVA sur FNP"


@dataclass(frozen=True)
class FnpConfig:
    """Paramètres métier du socle FNP, consommés par les tâches suivantes."""

    expense_account_pattern: str = FNP_ACCOUNT_PATTERN
    forbidden_accounts: frozenset[str] = FNP_FORBIDDEN_ACCOUNTS
    usual_vat_rates: tuple[float, ...] = FNP_COMMON_VAT_RATES
    line_tolerance: float = FNP_LINE_TOLERANCE
    total_tolerance: float = FNP_TOTAL_TOLERANCE
    force_vat: bool = True
    calculate_ht: bool = True
    reject_negative_ht: bool = True
    ignore_zero_amounts: bool = True
    debit_column: str = "Débit"
    credit_column: str = "Crédit"


_FNP_TEXT = {"Description", "N° compte", "Code analytique", "Calcul HT", "Note",
             "Source", "Statut"}
_FNP_NUM = {"Montant HT", "Taux TVA (%)", "TVA forcée", "TVA", "TTC"}


def empty_fnp_frame() -> pd.DataFrame:
    """Retourne une grille FNP vide avec des types pandas stables."""
    frame = pd.DataFrame({column: pd.Series(dtype="object") for column in FNP_ALL_COLUMNS})
    for column in _FNP_TEXT:
        frame[column] = pd.Series(dtype="string")
    # Les montants restent en object pour ne pas convertir silencieusement les
    # Decimal en float avant le calcul métier.
    for column in _FNP_NUM:
        frame[column] = pd.Series(dtype="object")
    frame["Ligne fichier"] = pd.Series(dtype="Int64")
    return frame.loc[:, list(FNP_ALL_COLUMNS)]

# Schéma PCA issu de l'onglet PCA du classeur de référence. Les colonnes
# calculées sont conservées dans la grille afin de permettre le contrôle et la
# traçabilité, mais seront toujours recalculées par le moteur PCA (tâche 3).
PCA_COLUMNS = (
    "Client", "N° facture", "Montant HT", "Code analytique", "Date début",
    "Date fin", "Jours", "Prorata", "CA P/L", "PCA bilan", "Compte",
)
PCA_CALCULATED_COLUMNS = ("Jours", "Prorata", "CA P/L", "PCA bilan")
PCA_TECHNICAL_COLUMNS = ("Source", "Ligne fichier")
PCA_ALL_COLUMNS = PCA_COLUMNS + PCA_TECHNICAL_COLUMNS
ACCOUNT_PCA = "4871"
ALLOWED_PCA_REVENUE_ACCOUNTS = ("706", "7069")
PCA_PIECE_LABEL_TEMPLATE = "PCA {month}"
_TEXT = {"Client", "Libellé facture", "Code analytique", "N° compte", "Raisons", "Actions"}
_NUM = {"Montant HT", "TVA %", "TVA", "TTC"}
_DATE = {"Date début", "Date fin", "Date facturation anticipée"}
_CCA_TEXT = {"Date facture", "Fournisseur", "N° compte", "Analytique", "Note", "Source", "Statut"}
def empty_fae_frame() -> pd.DataFrame:
    frame = pd.DataFrame({c: pd.Series(dtype="object") for c in FAE_COLUMNS})
    for c in _TEXT: frame[c] = pd.Series(dtype="string")
    for c in _NUM: frame[c] = pd.Series(dtype="Float64")
    for c in _DATE: frame[c] = pd.Series(dtype="datetime64[ns]")
    return frame.loc[:, list(FAE_COLUMNS)]


def empty_aae_frame() -> pd.DataFrame:
    """Retourne une grille AAE vide avec des types pandas stables."""
    frame = pd.DataFrame({column: pd.Series(dtype="object") for column in AAE_ALL_COLUMNS})
    for column in ("Client", "Libellé facture", "Code analytique", "N° compte", "Raisons", "Actions", "Source", "Statut"):
        frame[column] = pd.Series(dtype="string")
    for column in ("Montant HT", "TVA %", "TVA", "TTC"):
        frame[column] = pd.Series(dtype="object")
    for column in ("Date début", "Date fin"):
        frame[column] = pd.Series(dtype="datetime64[ns]")
    frame["Ligne fichier"] = pd.Series(dtype="Int64")
    return frame.loc[:, list(AAE_ALL_COLUMNS)]


def empty_cca_frame() -> pd.DataFrame:
    """Retourne une grille CCA vide avec des types pandas stables.

    ``Date facture`` accepte aussi la valeur métier ``FNP`` et reste donc du
    texte, comme le numéro de compte qui peut contenir des zéros significatifs.
    Les montants calculés sont conservés en ``object`` afin de préserver les
    ``Decimal`` jusqu'au moteur de calcul de la tâche 3.
    """
    frame = pd.DataFrame({column: pd.Series(dtype="object") for column in CCA_ALL_COLUMNS})
    for column in _CCA_TEXT:
        frame[column] = pd.Series(dtype="string")
    for column in ("Montant HT", "Jours période", "Jours restants", "Prorata",
                   "CCA", "Charge de l'exercice", "CCA forcé"):
        frame[column] = pd.Series(dtype="object")
    for column in ("Date début", "Date fin"):
        frame[column] = pd.Series(dtype="datetime64[ns]")
    frame["Ligne fichier"] = pd.Series(dtype="Int64")
    return frame.loc[:, list(CCA_ALL_COLUMNS)]


def pca_piece_label(month: Any) -> str:
    """Construit le libellé de pièce PCA, par exemple ``PCA 8``."""
    return PCA_PIECE_LABEL_TEMPLATE.format(month=month)


def pca_line_label(client: Any, invoice_number: Any, *, format_excel: bool = False) -> str:
    """Construit le libellé de ligne PCA.

    Le format par défaut conserve le numéro complet. ``format_excel=True``
    reproduit la compatibilité historique ``RIGHT 9`` du classeur.
    """
    client_text = str(client or "").strip()[:7]
    invoice_text = str(invoice_number or "").strip()
    if format_excel:
        invoice_text = invoice_text[-9:]
    return f"{client_text} {invoice_text}".strip()


def empty_pca_frame() -> pd.DataFrame:
    """Retourne une grille PCA vide avec des types pandas stables."""
    frame = pd.DataFrame({column: pd.Series(dtype="object") for column in PCA_ALL_COLUMNS})
    for column in ("Client", "N° facture", "Code analytique", "Compte", "Source"):
        frame[column] = pd.Series(dtype="string")
    for column in ("Montant HT", "Prorata", "CA P/L", "PCA bilan"):
        # Decimal n'est pas un dtype pandas natif : object évite une conversion
        # silencieuse en float avant le calcul métier.
        frame[column] = pd.Series(dtype="object")
    for column in ("Date début", "Date fin"):
        frame[column] = pd.Series(dtype="datetime64[ns]")
    for column in ("Jours", "Ligne fichier"):
        frame[column] = pd.Series(dtype="Int64")
    return frame.loc[:, list(PCA_ALL_COLUMNS)]
def _key(value: Any) -> str: return re.sub(r"\s+", " ", str(value or "").strip()).casefold()
def normalize_custom_column_name(name: Any, existing: Iterable[str] = ()) -> str:
    cleaned = re.sub(r"\s+", " ", str(name or "").strip())
    if not cleaned: raise ValueError("Le nom de la colonne personnalisée est vide.")
    if _key(cleaned) in {_key(c) for c in (*FAE_COLUMNS, *AAE_COLUMNS, *PCA_ALL_COLUMNS, *PCA_TECHNICAL_COLUMNS, *CCA_ALL_COLUMNS, *FNP_ALL_COLUMNS)}: raise ValueError(f"La colonne « {cleaned} » est standard et protégée.")
    if _key(cleaned) in {_key(c) for c in existing}: raise ValueError(f"La colonne « {cleaned} » existe déjà.")
    return cleaned
def normalize_custom_columns(names: Iterable[str], existing: Iterable[str] = ()) -> list[str]:
    prior = list(existing); result = []
    for name in names:
        value = normalize_custom_column_name(name, [*prior, *result]); result.append(value)
    return result
