"""INT01 wire validation, no pandas/model/credentials imported.

Structural schemas are exported from Zod; relational checks mirror contracts.ts.
Never normalize, impute, approve or mutate the supplied payload here.
"""
from __future__ import annotations
import calendar
import json
from pathlib import Path
from jsonschema import Draft202012Validator, FormatChecker

CONTRACT_VERSION = "payment-prediction/1.0.0"
SCHEMA_DIR = Path(__file__).resolve().parents[3] / "contracts" / "payment-prediction"

def _structure(kind: str, payload: object) -> None:
    json.dumps(payload, allow_nan=False)  # Reject NaN/Infinity: not JSON wire values.
    schema = json.loads((SCHEMA_DIR / f"{kind}.schema.json").read_text(encoding="utf-8"))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(payload)

def _fail(issues: list[str]) -> None:
    if issues:
        raise ValueError(";".join(dict.fromkeys(issues)))

def validate_request(value: dict) -> dict:
    """Return the unchanged validated request, or raise on contract violation."""
    _structure("request", value)
    issues: list[str] = []
    year, month, day = map(int, value["closingDate"].split("-"))
    if day != calendar.monthrange(year, month)[1]: issues.append("CLOSING_NOT_MONTH_END")
    invoices: set[tuple] = set()
    for h in value["historicalInvoices"]:
        key = (h["source"], h["invoiceId"])
        if key in invoices: issues.append("HISTORY_DUPLICATE_INVOICE")
        invoices.add(key)
        if h["invoiceDate"] > value["closingDate"]: issues.append("HISTORY_AFTER_CLOSING")
        if h["paymentStatus"] == "Paid" and h["datePaid"] is None: issues.append("PAID_DATE_MISSING")
        if h["paymentStatus"] == "Unpaid" and h["datePaid"] is not None: issues.append("UNPAID_HAS_PAID_DATE")
        if h["datePaid"] is not None and (h["datePaid"] > value["closingDate"] or h["datePaid"] < h["invoiceDate"]): issues.append("HISTORY_INVALID_PAID_DATE")
    pairs: set[tuple] = set()
    identities: dict[str, tuple] = {}
    for f in value["forecastEvents"]:
        if f["invoiceDate"] <= value["closingDate"]: issues.append("FORECAST_NOT_FUTURE")
        pair = (f["eventId"], f["scenario"])
        if pair in pairs: issues.append("DUPLICATE_EVENT_SCENARIO")
        pairs.add(pair)
        identity = tuple(f[k] for k in ("clientId", "billableCustomer", "shortCode", "periodStartDate", "periodEndDate", "invoiceDate", "project", "longCode", "revenueCategory", "revenueSubCategory", "dueDate", "paymentTerms"))
        if f["eventId"] in identities and identities[f["eventId"]] != identity: issues.append("EVENT_IDENTITY_CONFLICT")
        identities[f["eventId"]] = identity
    _fail(issues)
    return value

def validate_response(value: dict) -> dict:
    _structure("response", value)
    issues: list[str] = []
    pairs: set[tuple] = set()
    estimates: dict[str, tuple] = {}
    for r in value["rows"]:
        if any(r[k] != value[k] for k in ("runId", "modelVersion", "rulesVersion")): issues.append("RESPONSE_CONTEXT_MISMATCH")
        pair = (r["eventId"], r["scenario"])
        if pair in pairs: issues.append("DUPLICATE_EVENT_SCENARIO")
        pairs.add(pair)
        estimate = tuple(r[k] for k in ("predictedDatePaymentExpected", "predictedDelayDays", "method", "status"))
        if r["eventId"] in estimates and estimates[r["eventId"]] != estimate: issues.append("SCENARIO_ESTIMATE_CONFLICT")
        estimates[r["eventId"]] = estimate
        if r["status"] == "ESTIMATED":
            if any(r[k] is None for k in ("predictedDatePaymentExpected", "predictedDelayDays", "method")): issues.append("ESTIMATE_INCOMPLETE")
        else:
            if any(r[k] is not None for k in ("predictedDatePaymentExpected", "predictedDelayDays", "method", "interval", "confidence")): issues.append("NON_ESTIMATE_HAS_PREDICTION")
            if not r["reasonCodes"]: issues.append("REASON_REQUIRED")
        predicted = r["predictedDatePaymentExpected"]
        if predicted is not None and predicted <= value["closingDate"]: issues.append("PREDICTION_BEFORE_CLOSING")
        interval = r["interval"]
        if interval is not None and (interval["lower"] > interval["upper"] or predicted is None or interval["lower"] > predicted or interval["upper"] < predicted): issues.append("INVALID_INTERVAL")
    _fail(issues)
    return value

def validate_exchange(input_value: dict, output_value: dict) -> dict:
    req, res = validate_request(input_value), validate_response(output_value)
    if any(req[k] != res[k] for k in ("runId", "closingDate", "modelVersion", "rulesVersion", "featureVersion")): raise ValueError("EXCHANGE_CONTEXT_MISMATCH")
    expected = {(f["eventId"], f["scenario"]): f for f in req["forecastEvents"]}
    if len(expected) != len(res["rows"]): raise ValueError("EXCHANGE_POPULATION_MISMATCH")
    for r in res["rows"]:
        f = expected.get((r["eventId"], r["scenario"]))
        if f is None or any(r[k] != f[k] for k in ("clientId", "invoiceId", "sourceExpectedPaymentDate")): raise ValueError("EXCHANGE_IDENTITY_MISMATCH")
        if r["predictedDatePaymentExpected"] is not None and r["predictedDatePaymentExpected"] < f["invoiceDate"]: raise ValueError("EXCHANGE_PREDICTION_BEFORE_INVOICE")
    return res



