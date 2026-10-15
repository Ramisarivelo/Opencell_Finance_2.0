import unittest
from unittest.mock import Mock, patch

import requests

from opencell.integrations.pennylane.auth import load_settings
from opencell.integrations.pennylane.client import PennylaneClient
from opencell.integrations.pennylane.errors import PennylaneAPIError, PennylanePermissionError


def response(status, payload=None, text=""):
    result = Mock()
    result.status_code = status
    result.headers = {}
    result.content = b"" if payload is None and not text else b"json"
    result.text = text or ("" if payload is None else "payload")
    result.json.return_value = payload
    return result


class PennylaneClientTests(unittest.TestCase):
    def settings(self, **overrides):
        values = {"PENNYLANE_API_TOKEN": "token", "PENNYLANE_COMPANY_ID": "company"}
        values.update(overrides)
        return load_settings(environ=values)

    def test_get_sends_bearer_and_returns_json(self):
        session = Mock()
        session.request.return_value = response(200, {"data": [1]})
        result = PennylaneClient(self.settings(), session=session).get("/journals")
        self.assertEqual(result, {"data": [1]})
        call = session.request.call_args.kwargs
        self.assertEqual(call["headers"]["Authorization"], "Bearer token")
        self.assertEqual(call["timeout"], 20.0)
        self.assertRegex(call["headers"]["X-Correlation-ID"], r"^[0-9a-f]{32}$")

    def test_current_company_is_verified(self):
        session = Mock()
        session.request.return_value = response(200, {"company": {"id": "company", "name": "Dossier test"}})
        company = PennylaneClient(self.settings(), session=session).get_current_company()
        self.assertEqual(company.id, "company")
        self.assertEqual(company.name, "Dossier test")
        self.assertEqual(session.request.call_args.args[1].split("/v2")[-1], "/me")

    def test_current_company_mismatch_is_blocked(self):
        session = Mock()
        session.request.return_value = response(200, {"company": {"id": "other", "name": "Autre société"}})
        with self.assertRaisesRegex(PennylanePermissionError, "ne correspond pas"):
            PennylaneClient(self.settings(), session=session).get_current_company()

    def test_current_company_missing_in_response_is_explicit(self):
        session = Mock()
        session.request.return_value = response(200, {"data": {}})
        with self.assertRaisesRegex(PennylaneAPIError, "société absente"):
            PennylaneClient(self.settings(), session=session).get_current_company()

    def test_post_is_blocked_in_safe_default_mode(self):
        with self.assertRaises(PennylanePermissionError):
            PennylaneClient(self.settings()).post("/ledger_entries", json={})

    def test_retry_then_success_on_rate_limit(self):
        session = Mock()
        session.request.side_effect = [response(429, text="busy"), response(200, {"ok": True})]
        client = PennylaneClient(self.settings(), session=session, max_retries=1, backoff_seconds=0)
        with patch("opencell.integrations.pennylane.client.time.sleep"):
            self.assertEqual(client.get("/journals"), {"ok": True})
        self.assertEqual(session.request.call_count, 2)

    def test_http_error_does_not_expose_token(self):
        session = Mock()
        session.request.return_value = response(401, text="unauthorized")
        with self.assertRaises(PennylaneAPIError) as caught:
            PennylaneClient(self.settings(), session=session, max_retries=0).get("/me")
        self.assertEqual(caught.exception.status_code, 401)
        self.assertNotIn("token", str(caught.exception))

    def test_expired_token_is_reported_as_authentication_error(self):
        session = Mock()
        session.request.return_value = response(401, text="token expired")
        with self.assertRaises(PennylaneAPIError) as caught:
            PennylaneClient(self.settings(), session=session, max_retries=0).get("/me")
        self.assertEqual(caught.exception.status_code, 401)
        self.assertIn("Token Pennylane", caught.exception.user_message)

    def test_bad_request_is_reported_without_retry(self):
        session = Mock()
        session.request.return_value = response(400, text="bad request")
        with self.assertRaises(PennylaneAPIError) as caught:
            PennylaneClient(self.settings(), session=session, max_retries=2).get("/journals")
        self.assertEqual(caught.exception.status_code, 400)
        self.assertEqual(session.request.call_count, 1)

    def test_timeout_is_wrapped_without_exposing_headers(self):
        session = Mock()
        session.request.side_effect = requests.Timeout("timeout")
        with self.assertRaises(PennylaneAPIError) as caught:
            PennylaneClient(self.settings(), session=session, max_retries=0).get("/journals")
        self.assertIn("Erreur réseau", str(caught.exception))
        self.assertNotIn("Bearer", str(caught.exception))

    def test_malformed_json_response_is_explicit(self):
        session = Mock()
        result = response(200, text="not-json")
        result.json.side_effect = ValueError("invalid json")
        session.request.return_value = result
        with self.assertRaisesRegex(PennylaneAPIError, "Réponse JSON invalide"):
            PennylaneClient(self.settings(), session=session).get("/journals")

    def test_http_errors_expose_safe_user_message_and_correlation_id(self):
        session = Mock()
        session.request.return_value = response(403, text="forbidden")
        with self.assertRaises(PennylaneAPIError) as caught:
            PennylaneClient(self.settings(), session=session, max_retries=0).get("/journals")
        self.assertIn("Scope API", caught.exception.user_message)
        self.assertRegex(caught.exception.request_id, r"^[0-9a-f]{32}$")
        self.assertNotIn("forbidden", caught.exception.user_message)

    def test_post_is_not_retried_on_transient_error(self):
        session = Mock()
        session.request.return_value = response(503, text="temporary")
        settings = self.settings(PENNYLANE_READ_ONLY="false", PENNYLANE_DRY_RUN="false")
        with self.assertRaises(PennylaneAPIError) as caught:
            PennylaneClient(settings, session=session, max_retries=3).post("/ledger_entries", json={})
        self.assertEqual(caught.exception.status_code, 503)
        self.assertEqual(session.request.call_count, 1)
        self.assertIn("Incident temporaire", caught.exception.user_message)

    def test_network_error_is_wrapped(self):
        session = Mock()
        session.request.side_effect = requests.RequestException("offline")
        with self.assertRaises(PennylaneAPIError):
            PennylaneClient(self.settings(), session=session, max_retries=0).get("/me")


if __name__ == "__main__":
    unittest.main()
