"""Parsing tolérant des valeurs provenant de fichiers Excel ou CSV.

Le module ne contient aucune règle métier PCA/FAE. Il normalise seulement les
types d'entrée et lève des erreurs explicites lorsque la valeur n'est pas
interprétable.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
import math
import re
import unicodedata
from typing import Any

from .money import to_decimal

_NBSP = "\u00a0\u202f"
_EXCEL_EPOCH = datetime(1899, 12, 30)


@dataclass(frozen=True)
class InvoiceDate:
    """Résultat explicite du parsing de la date de facture CCA.

    ``kind`` vaut ``date``, ``fnp``, ``vide`` ou ``invalide``. Pour les trois
    derniers cas, ``date`` vaut ``None``. L'objet évite de confondre le texte
    métier « FNP » avec une date manquante.
    """

    kind: str
    date: date | None = None

    @property
    def genre(self) -> str:
        """Alias français conservé pour les consommateurs de l'interface."""
        return self.kind


@dataclass(frozen=True)
class VatRate:
    """Résultat explicite du parsing d'un taux TVA exprimé en pourcentage."""

    kind: str
    percentage: Decimal | None = None

    @property
    def genre(self) -> str:
        return self.kind

    @property
    def pourcentage(self) -> Decimal | None:
        """Alias français utilisé par les règles FNP."""
        return self.percentage


def parse_invoice_date(value: Any) -> InvoiceDate:
    """Parse une date de facture CCA ou le marqueur métier ``FNP``.

    Les dates texte américaines ne sont volontairement pas acceptées. Les
    nombres sont interprétés comme des numéros de série Excel, conformément
    à ``parse_date``. Une heure portée par un ``datetime`` est ignorée.
    """
    if value is None:
        return InvoiceDate("vide")
    if isinstance(value, bool):
        return InvoiceDate("invalide")
    if isinstance(value, datetime):
        return InvoiceDate("date", value.date())
    if isinstance(value, date):
        return InvoiceDate("date", value)
    text = clean_text(value)
    if not text:
        return InvoiceDate("vide")
    if text.casefold() == "fnp":
        return InvoiceDate("fnp")
    try:
        return InvoiceDate("date", parse_date(value))
    except (TypeError, ValueError, OverflowError):
        return InvoiceDate("invalide")


def format_invoice_date(value: InvoiceDate | Any) -> str:
    """Formate un résultat ``InvoiceDate`` en ``JJ/MM/AAAA`` ou ``FNP``."""
    if not isinstance(value, InvoiceDate):
        value = parse_invoice_date(value)
    if value.kind == "fnp":
        return "FNP"
    if value.kind == "date" and value.date is not None:
        return value.date.strftime("%d/%m/%Y")
    return ""


def clean_text(value: Any) -> str:
    """Nettoie un texte, en traitant les espaces normaux et insécables."""
    if value is None:
        return ""
    text = str(value).replace("\u00a0", " ").replace("\u202f", " ")
    return re.sub(r"\s+", " ", text).strip()


def parse_amount(value: Any) -> Decimal | None:
    """Convertit un montant français/international en ``Decimal``.

    Exemples acceptés : ``127 200,00``, ``127200.00`` et ``127 200 €``.
    Une chaîne non vide et non numérique lève ``ValueError``.
    """
    if value is None:
        return None
    if isinstance(value, bool):
        raise ValueError(f"Montant invalide : {value!r}.")
    text = clean_text(value)
    if not text:
        return None
    text = text.replace("€", "").replace("EUR", "").replace("eur", "")
    text = text.replace(" ", "").replace(_NBSP, "")
    if not text:
        return None
    # Autorise les séparateurs de milliers dans les deux conventions.
    if "," in text and "." in text:
        if text.rfind(",") > text.rfind("."):
            text = text.replace(".", "").replace(",", ".")
        else:
            text = text.replace(",", "")
    elif "," in text:
        text = text.replace(",", ".")
    try:
        result = Decimal(text)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Montant invalide : {value!r}.") from exc
    if not result.is_finite():
        raise ValueError(f"Montant non fini : {value!r}.")
    return result


def _excel_date(value: int | float) -> date:
    if not math.isfinite(float(value)) or not 0 <= float(value) <= 100000:
        raise ValueError(f"Numéro de série Excel invalide : {value!r}.")
    return (_EXCEL_EPOCH + timedelta(days=float(value))).date()


def parse_date(value: Any) -> date | None:
    """Convertit une date Excel ou texte en ``date``.

    Les formats texte acceptés sont ``JJ/MM/AAAA``, ``JJ/MM/AA`` et
    ``AAAA-MM-JJ``. Aucun format américain n'est déduit implicitement.
    """
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, bool):
        raise ValueError(f"Date invalide : {value!r}.")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if isinstance(value, float) and math.isnan(value):
            return None
        return _excel_date(value)
    text = clean_text(value)
    if not text:
        return None
    for fmt in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"Date invalide (formats attendus JJ/MM/AAAA, JJ/MM/AA ou AAAA-MM-JJ) : {value!r}.")


def normalize_label(text: Any) -> str:
    """Normalise un intitulé pour le repérage des en-têtes."""
    value = clean_text(text).lower()
    value = "".join(ch for ch in unicodedata.normalize("NFKD", value) if not unicodedata.combining(ch))
    # Conserver les distinctions métier avant de supprimer la ponctuation :
    # « TVA % » reste différent de « TVA », et « N° compte » devient « n compte ».
    value = value.replace("%", " pct ")
    value = re.sub(r"\bn\s*[º°]", "n ", value)
    value = re.sub(r"\bno\.?\s+", "n ", value)
    value = re.sub(r"[^\w\s]", " ", value, flags=re.UNICODE)
    return re.sub(r"\s+", " ", value).strip()


def parse_rate(value: Any) -> Decimal | None:
    """Convertit un taux (`0,2`, `20`, `20 %`) en ratio Decimal."""
    if value is None:
        return None
    text = clean_text(value)
    if not text:
        return None
    percent = text.endswith("%")
    raw = text[:-1].strip() if percent else text
    raw = raw.replace(" ", "").replace(_NBSP, "").replace(",", ".")
    try:
        rate = Decimal(raw)
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Taux de TVA illisible : {value!r}.") from exc
    if not rate.is_finite():
        raise ValueError(f"Taux de TVA non fini : {value!r}.")
    if percent or rate > 1:
        rate /= Decimal("100")
    if not Decimal("0") <= rate <= Decimal("1"):
        raise ValueError(f"Taux de TVA hors de 0 à 100 % : {value!r}.")
    return rate


def parse_vat_rate(value: Any) -> VatRate:
    """Parse un taux TVA et retourne un pourcentage, jamais un ratio.

    ``0.2`` est interprété comme une fraction (20 %), tandis que ``20`` et
    ``20 %`` sont des points de pourcentage. Une valeur vide est distincte
    d'une valeur invalide afin que la validation puisse produire le bon
    niveau d'alerte.
    """
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return VatRate("vide")
    text = clean_text(value)
    if not text:
        return VatRate("vide")
    has_percent = text.endswith("%")
    raw = text[:-1].strip() if has_percent else text
    raw = raw.replace(_NBSP, " ").replace(" ", "").replace(",", ".")
    try:
        number = Decimal(raw)
    except (InvalidOperation, ValueError):
        return VatRate("invalide")
    if not number.is_finite():
        return VatRate("invalide")
    percentage = number if has_percent or number > Decimal("1") else number * Decimal("100")
    if percentage < Decimal("0") or percentage > Decimal("100"):
        return VatRate("invalide")
    return VatRate("taux", percentage)


def format_vat_rate(value: VatRate | Any) -> str:
    """Formate un résultat TVA sous la forme ``20 %`` ou ``5,5 %``."""
    if not isinstance(value, VatRate):
        value = parse_vat_rate(value)
    if value.kind != "taux" or value.percentage is None:
        return ""
    rendered = format(value.percentage, "f")
    if "." in rendered:
        rendered = rendered.rstrip("0").rstrip(".")
    return rendered.replace(".", ",") + " %"
