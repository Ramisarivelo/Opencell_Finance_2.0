"""Parsing ligne par ligne des périodes PCA.

Trois sources de période sont acceptées, par ordre de priorité :

1. ``imputation_dates`` de la ligne Pennylane (dates d'imputation) ;
2. le libellé de ligne (``invoicelines_detailslabel``, ``label``,
   ``description``…) ;
3. la périodicité explicite de l'abonnement facturé
   (``billing_recurring_rule``), uniquement lorsque la ligne ne porte aucune
   période lisible.

Le parseur conserve le libellé original. Une période absente, incomplète ou
invalide est marquée ``quarantine`` afin qu'aucune ligne ne soit classée
silencieusement. Aucune période n'est déduite du montant, du total de facture
ou de la date d'émission.
"""
from __future__ import annotations

import re
import unicodedata
from calendar import monthrange
from dataclasses import asdict, dataclass, replace
from datetime import date
from typing import Any, Iterable, Mapping


MONTHS = {
    "janvier": 1, "jan": 1, "january": 1, "januar": 1,
    "fevrier": 2, "février": 2, "fev": 2, "févr": 2, "february": 2, "feb": 2,
    "mars": 3, "mar": 3, "march": 3,
    "avril": 4, "avr": 4, "april": 4, "apr": 4,
    "mai": 5, "may": 5,
    "juin": 6, "jun": 6, "june": 6,
    "juillet": 7, "juil": 7, "jul": 7, "july": 7,
    "aout": 8, "août": 8, "aug": 8, "august": 8,
    "septembre": 9, "sept": 9, "sep": 9, "september": 9,
    "octobre": 10, "oct": 10, "october": 10,
    "novembre": 11, "nov": 11, "november": 11,
    "decembre": 12, "décembre": 12, "dec": 12, "déc": 12, "december": 12,
}

# Durée moyenne d'un mois grégorien : c'est une constante calendaire
# (365,25 / 12), pas un seuil métier de « plus d'un mois ».
MEAN_MONTH_DAYS = 365.25 / 12

DEFAULT_LABEL_FIELDS = (
    "invoicelines_detailslabel", "invoice_lines_detailslabel", "details_label", "label", "description"
)

# Périodicité de l'abonnement Pennylane → catégorie PCA. Une périodicité
# absente de ce tableau (weekly, daily, intervalle atypique) n'est jamais
# forcée dans une catégorie métier.
RULE_PERIODICITIES = {
    ("monthly", 1): "monthly",
    ("monthly", 3): "quarterly",
    ("monthly", 6): "semiannual",
    ("monthly", 12): "annual",
    ("quarterly", 1): "quarterly",
    ("semiannual", 1): "semiannual",
    ("yearly", 1): "annual",
    ("annual", 1): "annual",
}


@dataclass(frozen=True)
class ParsedPcaPeriod:
    raw_label: str
    period_text: str
    status: str
    classification: str | None
    start_date: date | None
    end_date: date | None
    duration_days: int | None
    reason: str = ""

    def as_dict(self) -> dict[str, Any]:
        result = asdict(self)
        for key in ("start_date", "end_date"):
            if result[key] is not None:
                result[key] = result[key].isoformat()
        return result


def _fold(value: str) -> str:
    return unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode().lower()


def _date(value: str) -> date | None:
    value = value.strip()
    for pattern, order in (
        (r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$", "dmy"),
        (r"^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$", "ymd"),
    ):
        match = re.match(pattern, value)
        if not match:
            continue
        parts = [int(x) for x in match.groups()]
        try:
            return date(*parts) if order == "ymd" else date(parts[2], parts[1], parts[0])
        except ValueError:
            return None
    return None


def _month_boundary(year: int, month: int) -> tuple[date, date]:
    return date(year, month, 1), date(year, month, monthrange(year, month)[1])


def _months_between(start: date, end: date) -> int:
    """Nombre de mois de la période, aux bornes calendaires puis à la durée.

    Une période calendaire (début le 1er, fin au dernier jour du mois) est
    mesurée par les mois couverts. Une période à bornes libres est mesurée par
    sa durée inclusive rapportée à la durée moyenne d'un mois. Le résultat est
    toujours au moins égal à 1.
    """
    if start.year == end.year and start.month == end.month:
        return 1
    if start.day == 1 and end.day == monthrange(end.year, end.month)[1]:
        return (end.year - start.year) * 12 + end.month - start.month + 1
    duration_days = (end - start).days + 1
    return max(1, round(duration_days / MEAN_MONTH_DAYS))


def _classification(start: date, end: date) -> str:
    """Classifie la période en mensuel, trimestriel, semestriel ou annuel.

    Les bornes hors calendrier qui ne correspondent à aucune de ces durées
    restent ``custom`` : elles ne sont jamais forcées dans une catégorie.
    """
    months = _months_between(start, end)
    return {1: "monthly", 3: "quarterly", 6: "semiannual", 12: "annual"}.get(months, "custom")


def _period_reason(prefix: str, start: date, end: date) -> str:
    months = _months_between(start, end)
    labels = {1: "1 mois", 3: "3 mois", 6: "6 mois", 12: "12 mois"}
    detail = labels.get(months, f"{months} mois")
    return f"{prefix} ({detail})"


def parse_pca_period(label: Any) -> ParsedPcaPeriod:
    """Parse le texte de période présent après le séparateur ``|``.

    Un mois seul est reconnu comme mensuel, même sans année. Les dates sont
    calculées uniquement lorsqu'une borne complète est fournie.
    """
    raw = "" if label is None else str(label).strip()
    text = raw.split("|", 1)[1].strip() if "|" in raw else raw
    if not text:
        return ParsedPcaPeriod(raw, text, "quarantine", None, None, None, None, "libellé vide")
    normalized = _fold(text).strip(" .")
    month_match = re.fullmatch(r"([a-zA-ZÀ-ÿ]+)(?:\s+(\d{4}))?", normalized)
    if month_match and month_match.group(1) in {_fold(x) for x in MONTHS}:
        month = MONTHS.get(month_match.group(1)) or MONTHS.get(next((x for x in MONTHS if _fold(x) == month_match.group(1)), ""))
        year = int(month_match.group(2)) if month_match.group(2) else None
        start = end = None
        if year and month:
            start, end = _month_boundary(year, month)
        return ParsedPcaPeriod(raw, text, "recognized", "monthly", start, end,
                               (end - start).days + 1 if start and end else None,
                               "mois simple")
    # Accepte « du 01/07/2026 au 31/12/2026 » et les séparateurs usuels.
    date_tokens = re.findall(r"\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}[/-]\d{1,2}[/-]\d{1,2}", text)
    if len(date_tokens) != 2:
        return ParsedPcaPeriod(raw, text, "quarantine", None, None, None, None,
                               "aucun intervalle de deux dates complet")
    start, end = _date(date_tokens[0]), _date(date_tokens[1])
    if start is None or end is None:
        return ParsedPcaPeriod(raw, text, "quarantine", None, start, end, None, "date invalide")
    if end < start:
        return ParsedPcaPeriod(raw, text, "quarantine", None, start, end, None, "date de fin antérieure au début")
    return ParsedPcaPeriod(raw, text, "recognized", _classification(start, end), start, end,
                           (end - start).days + 1, _period_reason("intervalle de dates", start, end))


def _imputation_period(row: Mapping[str, Any]) -> ParsedPcaPeriod | None:
    """Lit ``imputation_dates`` de la ligne, lorsqu'il est présent."""
    value = row.get("imputation_dates")
    if value in (None, ""):
        return None
    if not isinstance(value, Mapping):
        text = str(value)
        return ParsedPcaPeriod(text, text, "quarantine", None, None, None, None, "dates d'imputation invalides")
    start_raw = str(value.get("start_date") or "").strip()
    end_raw = str(value.get("end_date") or "").strip()
    text = f"{start_raw} - {end_raw}".strip(" -")
    start, end = _date(start_raw), _date(end_raw)
    if start is None or end is None:
        return ParsedPcaPeriod(text, text, "quarantine", None, start, end, None, "dates d'imputation incomplètes")
    if end < start:
        return ParsedPcaPeriod(text, text, "quarantine", None, start, end, None,
                               "date de fin d'imputation antérieure au début")
    return ParsedPcaPeriod(text, text, "recognized", _classification(start, end), start, end,
                           (end - start).days + 1, _period_reason("dates d'imputation", start, end))


def rule_periodicity(rule: Any) -> str | None:
    """Traduit la règle récurrente Pennylane en périodicité PCA.

    ``None`` signifie que la périodicité n'entre dans aucune catégorie
    validée : elle ne doit alors être ni forcée ni utilisée pour exclure.
    """
    if not isinstance(rule, Mapping):
        return None
    kind = _fold(str(rule.get("rule_type") or "").strip())
    if not kind:
        return None
    try:
        interval = int(rule.get("interval") or 1)
    except (TypeError, ValueError):
        return None
    return RULE_PERIODICITIES.get((kind, interval))


def _rule_period(row: Mapping[str, Any]) -> ParsedPcaPeriod | None:
    """Construit la période proposée par la règle d'abonnement facturé."""
    rule = row.get("billing_recurring_rule")
    if not isinstance(rule, Mapping):
        return None
    interval = rule.get("interval") or 1
    text = f"{rule.get('rule_type')} × {interval}"
    periodicity = rule_periodicity(rule)
    if periodicity == "monthly":
        # Une facturation mensuelle n'a pas besoin de dates pour être exclue.
        return ParsedPcaPeriod(text, text, "recognized", "monthly", None, None, None,
                               "règle d'abonnement mensuel Pennylane")
    if periodicity is None:
        return ParsedPcaPeriod(text, text, "quarantine", None, None, None, None,
                               "périodicité d'abonnement hors catégories validées")
    # Une périodicité non mensuelle sans dates de service ne peut pas être
    # calculée : elle reste en quarantaine plutôt que d'inventer des bornes.
    return ParsedPcaPeriod(text, text, "quarantine", periodicity, None, None, None,
                           "périodicité d'abonnement sans dates de service")


def _label_period(row: Mapping[str, Any], label_fields: tuple[str, ...]) -> tuple[ParsedPcaPeriod, str]:
    for field in label_fields:
        value = row.get(field)
        if value not in (None, ""):
            return parse_pca_period(value), field
    return parse_pca_period(""), ""


def parse_pca_line(row: Mapping[str, Any], *, label_fields: tuple[str, ...] = DEFAULT_LABEL_FIELDS) -> dict[str, Any]:
    """Ajoute le résultat du parsing à une ligne sans perdre les champs bruts."""
    label_period, label_source = _label_period(row, label_fields)
    imputation = _imputation_period(row)
    rule = _rule_period(row)

    if imputation is not None:
        parsed, source = imputation, "imputation_dates"
    else:
        parsed, source = label_period, label_source
        if parsed.status != "recognized" and rule is not None:
            if rule.status == "recognized":
                parsed, source = rule, "billing_recurring_rule"
            else:
                parsed = replace(parsed, reason=f"{parsed.reason} ; {rule.reason}")
                source = "billing_recurring_rule"

    conflict = ""
    if (rule is not None and rule.status == "recognized" and parsed.status == "recognized"
            and (rule.classification == "monthly") != (parsed.classification == "monthly")):
        conflict = (f"période de ligne « {parsed.classification} » "
                    f"contre abonnement « {rule.classification} »")

    result = dict(row)
    result.update({"PCA_Period_Text": parsed.period_text, "PCA_Period_Status": parsed.status,
                   "PCA_Periodicity": parsed.classification, "PCA_Date_Debut": parsed.start_date,
                   "PCA_Date_Fin": parsed.end_date, "PCA_Period_Days": parsed.duration_days,
                   "PCA_Period_Reason": parsed.reason, "PCA_Period_Source": source,
                   "PCA_Period_Conflict": conflict})
    return result


def parse_pca_lines(rows: Iterable[Mapping[str, Any]], **kwargs: Any) -> list[dict[str, Any]]:
    return [parse_pca_line(row, **kwargs) for row in rows]


__all__ = ["DEFAULT_LABEL_FIELDS", "MEAN_MONTH_DAYS", "MONTHS", "ParsedPcaPeriod",
           "RULE_PERIODICITIES", "parse_pca_line", "parse_pca_lines", "parse_pca_period",
           "rule_periodicity"]
