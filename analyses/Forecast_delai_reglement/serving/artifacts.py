"""Load only a server-pinned, approved native engine and verify its parity.

The directory and manifest digest must come from protected server configuration,
never from uploads. Pickle is executable trusted code, not a sandbox.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import importlib.metadata
import json
from pathlib import Path
import pickle
import sys

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = (
    'numpy', 'pandas', 'scipy', 'jsonschema', 'attrs',
    'jsonschema-specifications', 'referencing', 'rpds-py',
    'python-dateutil', 'pytz', 'tzdata', 'six', 'fqdn', 'idna',
    'isoduration', 'jsonpointer', 'rfc3339-validator', 'rfc3986-validator',
    'rfc3987-syntax', 'uri-template', 'webcolors', 'arrow', 'lark',
)


class ServingArtifactError(ValueError):
    """Stable diagnostic code, safe to return without source data."""


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def required_code_hashes() -> dict[str, str]:
    files = sorted((ROOT / 'serving').glob('*.py'))
    files += sorted((ROOT / 'src/opencell_payment').glob('*.py'))
    files += [ROOT / 'serving/manifest.schema.json', ROOT / 'requirements-serving-int04.lock']
    files += sorted((ROOT.parent.parent / 'contracts/payment-prediction').glob('*.schema.json'))
    return {
        (p.relative_to(ROOT).as_posix() if p.is_relative_to(ROOT)
         else '../../' + p.relative_to(ROOT.parent.parent).as_posix()): digest(p.read_bytes())
        for p in files
    }


def runtime_environment() -> dict:
    return {
        'python': f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}',
        'packages': {p: importlib.metadata.version(p) for p in PACKAGES},
    }


def _json(data: bytes) -> dict:
    def unique(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ServingArtifactError('MANIFEST_DUPLICATE_KEY')
            result[key] = value
        return result
    return json.loads(data.decode('utf-8-sig'), object_pairs_hook=unique)


def _file(root: Path, spec: dict) -> bytes:
    relative = Path(spec['path'])
    if relative.is_absolute() or '..' in relative.parts:
        raise ServingArtifactError('ARTIFACT_PATH_REJECTED')
    target = (root / relative).resolve()
    if not target.is_relative_to(root.resolve()) or not target.is_file():
        raise ServingArtifactError('ARTIFACT_PATH_REJECTED')
    if target.stat().st_size > 256 * 1024 * 1024:
        raise ServingArtifactError('ARTIFACT_SIZE_LIMIT')
    data = target.read_bytes()
    if digest(data) != spec['sha256']:
        raise ServingArtifactError('ARTIFACT_HASH_MISMATCH')
    return data


@dataclass(frozen=True)
class VerifiedEngine:
    manifest: dict
    bundle: object
    verification_mode: str


def load_engine(directory: str | Path, expected_manifest_sha256: str,
                *, mode: str = 'production') -> VerifiedEngine:
    if mode not in {'production', 'pilot', 'synthetic-test'}:
        raise ServingArtifactError('EXECUTION_MODE_INVALID')
    if (len(expected_manifest_sha256) != 64
            or any(c not in '0123456789abcdef' for c in expected_manifest_sha256)):
        raise ServingArtifactError('APPROVAL_MANIFEST_NOT_PINNED')
    directory = Path(directory).resolve()
    path = (directory / 'manifest.json').resolve()
    if not path.is_relative_to(directory):
        raise ServingArtifactError('ARTIFACT_PATH_REJECTED')
    if not path.is_file() or path.stat().st_size > 256_000:
        raise ServingArtifactError('APPROVAL_MANIFEST_MISSING')
    manifest_bytes = path.read_bytes()
    if digest(manifest_bytes) != expected_manifest_sha256:
        raise ServingArtifactError('MANIFEST_HASH_MISMATCH')
    manifest = _json(manifest_bytes)
    schema = json.loads((ROOT / 'serving/manifest.schema.json').read_text(encoding='utf-8-sig'))
    Draft202012Validator(schema, format_checker=FormatChecker()).validate(manifest)
    approval = manifest['approval']
    # Pilot serving is read-only and may run before formal references exist.
    # Publication remains impossible because the response is always false.
    if mode != 'pilot' and (approval['status'] != 'APPROVED' or not approval['approvedBy']
            or not approval['approvedAt'] or not approval['evidenceRefs']):
        raise ServingArtifactError('MODEL_APPROVAL_PENDING')
    if (manifest['purpose'] == 'SYNTHETIC_TEST_ONLY') != (mode == 'synthetic-test'):
        raise ServingArtifactError('ARTIFACT_PURPOSE_REJECTED')
    if manifest['codeSha256'] != required_code_hashes():
        raise ServingArtifactError('ENGINE_CODE_MISMATCH')
    if manifest['environment'] != runtime_environment():
        raise ServingArtifactError('ENGINE_ENVIRONMENT_MISMATCH')
    reference = _json(_file(directory, manifest['parityReference']))
    if reference.get('syntheticTestData') is not (mode == 'synthetic-test'):
        raise ServingArtifactError('REFERENCE_PURPOSE_REJECTED')
    model_bytes = _file(directory, manifest['artifact'])
    # Deserialisation is intentionally after every trust and digest check.
    bundle = pickle.loads(model_bytes)
    from .predictor import check_bundle, _predict_verified, assert_reference_parity
    check_bundle(manifest, bundle)
    required_methods = {method for _, method in bundle.selector.routes}
    if bundle.selector.default_method is not None:
        required_methods.add(bundle.selector.default_method)
    covered_methods = {
        bundle.selector.method_for(event['clientId'])
        for event in reference['request']['forecastEvents']
    }
    if not required_methods.issubset(covered_methods):
        raise ServingArtifactError('REFERENCE_METHOD_COVERAGE_MISSING')
    engine = VerifiedEngine(manifest, bundle, mode)
    assert_reference_parity(reference, _predict_verified(reference['request'], engine))
    return engine


