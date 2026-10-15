"""Client HTTP Pennylane avec garde-fous et retries contrôlés.

Ce client ne connaît pas les règles PCA/FAE/AAE/CCA/FNP. Il fournit seulement
un transport testable ; les extracteurs et exporteurs seront ajoutés ensuite.
"""
from __future__ import annotations

import time
import uuid
from typing import Any, Mapping

import requests

from .auth import PennylaneSettings
from .errors import PennylaneAPIError, PennylanePermissionError, http_user_message
from .schemas import PennylaneCompany


RETRY_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
RETRYABLE_METHODS = frozenset({"GET"})


class PennylaneClient:
    """Client minimal et réutilisable pour l'API Pennylane v2."""

    def __init__(self, settings: PennylaneSettings, *, session: requests.Session | None = None,
                 timeout: float = 20.0, max_retries: int = 2,
                 backoff_seconds: float = 0.2) -> None:
        if timeout <= 0 or max_retries < 0 or backoff_seconds < 0:
            raise ValueError("timeout, max_retries et backoff_seconds doivent être valides.")
        self.settings = settings
        self.session = session or requests.Session()
        self.timeout = timeout
        self.max_retries = max_retries
        self.backoff_seconds = backoff_seconds

    def _url(self, path: str) -> str:
        if not path or not path.startswith("/"):
            raise ValueError("Le chemin Pennylane doit commencer par '/'.")
        return f"{self.settings.base_url}{path}"

    @staticmethod
    def _body(response: requests.Response) -> str:
        try:
            text = response.text or ""
        except Exception:
            text = ""
        return text[:2000]

    def request(self, method: str, path: str, *, params: Mapping[str, Any] | None = None,
                json: Any = None, for_write: bool = False) -> Any:
        """Exécute une requête JSON avec retry sur erreurs transitoires.

        Les exceptions ne contiennent jamais les en-têtes d'authentification.
        """
        method = method.upper()
        if method not in {"GET", "POST", "PUT", "PATCH", "DELETE"}:
            raise ValueError(f"Méthode HTTP non prise en charge : {method}.")
        self.settings.validate(for_write=for_write or method != "GET")
        url = self._url(path)
        headers = self.settings.headers()
        headers["Content-Type"] = "application/json"
        request_id = uuid.uuid4().hex
        headers["X-Correlation-ID"] = request_id
        attempts = self.max_retries + 1 if method in RETRYABLE_METHODS else 1
        last_response: requests.Response | None = None
        for attempt in range(attempts):
            try:
                response = self.session.request(
                    method, url, headers=headers, params=params, json=json,
                    timeout=self.timeout,
                )
            except requests.RequestException as exc:
                if attempt + 1 >= attempts:
                    raise PennylaneAPIError(
                        f"Erreur réseau Pennylane sur {method} {path} : {exc}", endpoint=path, request_id=request_id
                    ) from exc
                time.sleep(self.backoff_seconds * (2 ** attempt))
                continue
            last_response = response
            if response.status_code not in RETRY_STATUS_CODES or attempt + 1 >= attempts:
                break
            retry_after = response.headers.get("Retry-After")
            try:
                delay = max(0.0, min(float(retry_after), 10.0)) if retry_after else self.backoff_seconds * (2 ** attempt)
            except (TypeError, ValueError):
                delay = self.backoff_seconds * (2 ** attempt)
            time.sleep(delay)
        assert last_response is not None
        if not 200 <= last_response.status_code < 300:
            raise PennylaneAPIError(
                f"{http_user_message(last_response.status_code)} (HTTP {last_response.status_code} sur {method} {path}).",
                status_code=last_response.status_code, endpoint=path,
                response_body=self._body(last_response), request_id=request_id,
            )
        if not last_response.content:
            return None
        try:
            return last_response.json()
        except ValueError as exc:
            raise PennylaneAPIError(
                f"Réponse JSON invalide de Pennylane sur {method} {path}.",
                status_code=last_response.status_code, endpoint=path,
                response_body=self._body(last_response), request_id=request_id,
            ) from exc

    def get_current_company(self) -> PennylaneCompany:
        """Authentifie le token et vérifie la société configurée via ``/me``.

        Le contrôle est volontairement en lecture seule. Un token valide qui
        appartient à une autre société est refusé afin d'éviter d'importer ou
        de publier dans le mauvais dossier.
        """
        payload = self.get("/me")
        if not isinstance(payload, Mapping):
            raise PennylaneAPIError(
                "Réponse /me Pennylane invalide : objet société absent.",
                endpoint="/me",
            )
        raw_company = payload.get("company")
        if not isinstance(raw_company, Mapping):
            data = payload.get("data")
            raw_company = data.get("company") if isinstance(data, Mapping) else None
        if not isinstance(raw_company, Mapping):
            raise PennylaneAPIError(
                "Réponse /me Pennylane invalide : société absente.",
                endpoint="/me",
            )
        company_id = str(raw_company.get("id") or raw_company.get("uuid") or "").strip()
        company_name = str(raw_company.get("name") or raw_company.get("company_name") or "").strip()
        if not company_id:
            raise PennylaneAPIError(
                "Réponse /me Pennylane invalide : identifiant société absent.",
                endpoint="/me",
            )
        expected = str(self.settings.company_id or "").strip()
        if expected and company_id != expected:
            raise PennylanePermissionError(
                "La société Pennylane authentifiée ne correspond pas à "
                f"PENNYLANE_COMPANY_ID ({expected}). Société reçue : {company_id}."
            )
        return PennylaneCompany(id=company_id, name=company_name)

    def get(self, path: str, *, params: Mapping[str, Any] | None = None) -> Any:
        return self.request("GET", path, params=params)

    def post(self, path: str, *, json: Any = None) -> Any:
        return self.request("POST", path, json=json, for_write=True)

    def patch(self, path: str, *, json: Any = None) -> Any:
        """Met à jour partiellement une ressource après validation explicite."""
        return self.request("PATCH", path, json=json, for_write=True)


__all__ = ["PennylaneClient", "RETRY_STATUS_CODES"]


