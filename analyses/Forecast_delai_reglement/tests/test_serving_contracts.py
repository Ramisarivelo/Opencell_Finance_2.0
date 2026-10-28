"""Shared synthetic contract cases, not real invoices or predictions."""
import copy
import json
from pathlib import Path
import pytest
from jsonschema.exceptions import ValidationError
from serving.contracts import validate_request, validate_response, validate_exchange
CORPUS = json.loads((Path(__file__).resolve().parents[3] / 'contracts/payment-prediction/cases.json').read_text(encoding='utf8'))
@pytest.mark.parametrize('case', CORPUS['cases'], ids=lambda c:c['name'])
def test_shared_contract(case):
    assert CORPUS['syntheticTestData'] is True
    before=copy.deepcopy(case['payload'])
    value=case['payload']
    accepted=False
    try:
        if case['kind']=='request': validate_request(value)
        elif case['kind']=='response': validate_response(value)
        else: validate_exchange(value['request'],value['response'])
        accepted=True
    except (ValueError, ValidationError):
        accepted=False
    assert accepted is case['valid']
    assert value==before

