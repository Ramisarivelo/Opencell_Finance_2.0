"""Local JSON stdin/stdout boundary; no activation, database writes or publication."""
from __future__ import annotations
import json
import os
import sys
from .artifacts import ServingArtifactError, load_engine

MAX_REQUEST_BYTES = 32 * 1024 * 1024

def main() -> int:
    try:
        directory = os.environ.get("PAYMENT_PREDICTION_ENGINE_DIRECTORY", "")
        pin = os.environ.get("PAYMENT_PREDICTION_ENGINE_MANIFEST_SHA256", "")
        if not directory or not pin:
            raise ServingArtifactError("APPROVED_ENGINE_NOT_CONFIGURED")
        pilot = os.environ.get("PAYMENT_PREDICTION_PILOT_MODE", "false").strip().lower() == "true"
        engine = load_engine(directory, pin, mode="pilot" if pilot else "production")
        if sys.argv[1:] == ["--check"]:
            print(json.dumps({"status": "READY", "publicationAuthorized": False}))
            return 0
        if sys.argv[1:]:
            raise ServingArtifactError("ENGINE_ARGUMENTS_INVALID")
        raw = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
        if len(raw) > MAX_REQUEST_BYTES:
            raise ServingArtifactError("REQUEST_SIZE_LIMIT")
        from .predictor import predict_request
        response = predict_request(json.loads(raw), engine)
        print(json.dumps(response, ensure_ascii=False, allow_nan=False))
        return 0
    except Exception as exc:
        # Never echo input, paths, historical invoices or deserialisation details.
        code = str(exc) if isinstance(exc, ServingArtifactError) else "ENGINE_REQUEST_REJECTED"
        print(json.dumps({"status": "BLOCKED", "code": code, "publicationAuthorized": False}), file=sys.stderr)
        return 2

if __name__ == "__main__":
    raise SystemExit(main())

