"""Évaluation sûre des expressions arithmétiques FNP.

Seule une petite grammaire AST est autorisée. Le texte fourni par un fichier
ou par l'utilisateur n'est jamais exécuté avec ``eval`` ou ``exec``.
"""
from __future__ import annotations

import ast
import math
import re
from decimal import Decimal, DivisionByZero, InvalidOperation, localcontext
from typing import Any, Mapping


class ExpressionError(ValueError):
    """Expression absente, interdite ou impossible à calculer."""


_MAX_LENGTH = 200
_MAX_ABS = Decimal("1e12")
_ALLOWED_BINARY = (ast.Add, ast.Sub, ast.Mult, ast.Div)
_ALLOWED_UNARY = (ast.UAdd, ast.USub)


def _prepare(text: Any) -> str:
    if text is None:
        raise ExpressionError("L'expression est vide.")
    value = str(text).strip()
    if value.startswith("="):
        value = value[1:].strip()
    if not value:
        raise ExpressionError("L'expression est vide.")
    if len(value) > _MAX_LENGTH:
        raise ExpressionError("L'expression dépasse 200 caractères.")
    # Les espaces entre deux chiffres sont des séparateurs de milliers ; les
    # autres espaces sont supprimés pour accepter une saisie Excel courante.
    value = re.sub(r"(?<=\d)[ \u00a0\u202f](?=\d)", "", value)
    value = re.sub(r"\s+", "", value)
    value = value.replace(",", ".")
    return value


def _decimal_constant(node: ast.Constant) -> Decimal:
    if isinstance(node.value, bool) or not isinstance(node.value, (int, float)):
        raise ExpressionError("Seuls les nombres sont autorisés dans l'expression.")
    try:
        result = Decimal(str(node.value))
    except (InvalidOperation, ValueError) as exc:
        raise ExpressionError("Constante numérique invalide.") from exc
    if not result.is_finite():
        raise ExpressionError("Le résultat doit être fini.")
    return result


def _check_result(value: Decimal) -> Decimal:
    if not value.is_finite():
        raise ExpressionError("Le résultat de l'expression n'est pas fini.")
    if abs(value) > _MAX_ABS:
        raise ExpressionError("Le résultat dépasse la limite autorisée (10^12).")
    return value


def _evaluate(node: ast.AST, variables: Mapping[str, Any]) -> Decimal:
    if isinstance(node, ast.Expression):
        return _evaluate(node.body, variables)
    if isinstance(node, ast.Constant):
        return _decimal_constant(node)
    if isinstance(node, ast.Name):
        if node.id != "MOIS" or node.id not in variables:
            raise ExpressionError("Seul le nom MOIS fourni par le moteur est autorisé.")
        try:
            return _check_result(Decimal(str(variables[node.id])))
        except (InvalidOperation, ValueError) as exc:
            raise ExpressionError("La valeur de MOIS est invalide.") from exc
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, _ALLOWED_UNARY):
        value = _evaluate(node.operand, variables)
        return _check_result(+value if isinstance(node.op, ast.UAdd) else -value)
    if isinstance(node, ast.BinOp) and isinstance(node.op, _ALLOWED_BINARY):
        left = _evaluate(node.left, variables)
        right = _evaluate(node.right, variables)
        try:
            if isinstance(node.op, ast.Add):
                result = left + right
            elif isinstance(node.op, ast.Sub):
                result = left - right
            elif isinstance(node.op, ast.Mult):
                result = left * right
            else:
                if right == 0:
                    raise ExpressionError("Division par zéro interdite.")
                result = left / right
        except (DivisionByZero, InvalidOperation, ZeroDivisionError) as exc:
            raise ExpressionError("Impossible de calculer l'expression.") from exc
        return _check_result(result)
    raise ExpressionError("Expression non autorisée : seuls +, -, *, / et MOIS sont acceptés.")


def _parse(text: Any) -> ast.Expression:
    prepared = _prepare(text)
    try:
        tree = ast.parse(prepared, mode="eval")
    except (SyntaxError, ValueError, TypeError) as exc:
        raise ExpressionError("Syntaxe d'expression invalide.") from exc
    if not isinstance(tree, ast.Expression):
        raise ExpressionError("Expression invalide.")
    return tree


def safe_eval(text: Any, variables: Mapping[str, Any] | None = None) -> Decimal:
    """Évalue une expression arithmétique autorisée avec ``Decimal``."""
    with localcontext() as context:
        context.prec = 28
        return _check_result(_evaluate(_parse(text), variables or {}))


def is_pure_arithmetic(text: Any) -> bool:
    """Indique si l'expression ne contient que nombres et opérateurs."""
    try:
        tree = _parse(text)
    except ExpressionError:
        return False
    return not any(isinstance(node, ast.Name) for node in ast.walk(tree))
