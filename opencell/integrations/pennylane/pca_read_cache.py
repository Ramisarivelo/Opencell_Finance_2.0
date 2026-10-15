"""Index local borné : les en-têtes sont relus, les détails sont invalidés par changelog."""
from copy import deepcopy
from hashlib import sha256
import json
from time import time

TTL = 600
FULL_REFRESH = 86400


def cache_path(company, namespace='', directory=None):
    from pathlib import Path
    import os
    directory = directory or os.environ.get('OPENCELL_PCA_CACHE_DIR')
    root = Path(directory) if directory else Path(__file__).resolve().parents[3] / 'data' / 'cache' / 'pca'
    key = sha256(f'{namespace}|{company}'.encode()).hexdigest()
    return root / f'{key}.json'


def read_disk_cache(company, namespace='', directory=None):
    try:
        value = json.loads(cache_path(company, namespace, directory).read_text(encoding='utf-8'))
        if value.get('version') == 1 and str(value.get('company_id')) == str(company) and isinstance(value.get('invoices'), dict):
            return value
    except (OSError, ValueError, AttributeError):
        pass
    return None


def save_disk_cache(cache, namespace='', directory=None):
    from uuid import uuid4
    target = cache_path(cache['company_id'], namespace, directory)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + '.' + uuid4().hex + '.tmp')
    try:
        temporary.write_text(json.dumps({**cache, 'version': 1}, default=str), encoding='utf-8')
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def unchanged_invoice_ids(client, documents, cache, *, now=None):
    """Valide les lignes anciennes par changelog ; aucun repli silencieux sur erreur."""
    from datetime import datetime, timezone
    now = time() if now is None else now
    if not cache:
        return set(), 'Première lecture : index local à constituer.'
    entries = cache.get('invoices', {})
    candidates = {str(d.id) for d in documents if TTL <= now - entries.get(str(d.id), {}).get('_cached_at', 0) < FULL_REFRESH}
    if not candidates:
        return set(), 'Cache récent ou relecture complète des détails expirés.'
    since = min(entries[k]['_cached_at'] for k in candidates) - 300
    params = {'limit': 1000, 'start_date': datetime.fromtimestamp(since, timezone.utc).isoformat()}
    changed, cursors = set(), set()
    try:
        for _ in range(100):
            payload = client.get('/changelogs/customer_invoices', params=params)
            if not isinstance(payload, dict) or not isinstance(payload.get('items'), list) or not isinstance(payload.get('has_more'), bool):
                raise ValueError('Changelog incomplet')
            for event in payload['items']:
                if not isinstance(event, dict) or event.get('id') is None or event.get('operation') not in {'insert', 'update', 'delete'}:
                    raise ValueError('Événement non reconnu')
                changed.add(str(event['id']))
            if not payload['has_more']:
                return candidates - changed, f'Changelog vérifié ; {len(changed)} identifiant(s) modifié(s).'
            cursor = payload.get('next_cursor')
            if not cursor or str(cursor) in cursors:
                raise ValueError('Pagination incomplète')
            cursors.add(str(cursor))
            params = {'limit': 1000, 'cursor': cursor}
        raise ValueError('Limite de pagination')
    except Exception:
        return set(), 'Changelog indisponible ou incomplet : relecture des détails expirés.'


def fingerprint(document):
    return sha256(json.dumps(document.raw, sort_keys=True, default=str).encode()).hexdigest()


def prepare_cache(documents, cache, company, *, force=False, now=None, verified_unchanged=()):
    now = time() if now is None else now
    if force or not cache or cache.get('company_id') != str(company):
        return None, 0
    entries = {}
    for doc in documents:
        old = cache.get('invoices', {}).get(str(doc.id), {})
        age = now - old.get('_cached_at', 0)
        valid_age = 0 <= age < TTL or (str(doc.id) in verified_unchanged and 0 <= age < FULL_REFRESH)
        if (valid_age and old.get('_fingerprint') == fingerprint(doc)
                and old.get('complete') and old.get('analytics_complete') and not old.get('error')):
            entries[str(doc.id)] = deepcopy(old)
            if age >= TTL:
                # Le changelog de facture ne garantit pas les changements de référentiels.
                for key in ('analytics_complete', 'analytic_pages_complete', 'analytic_rows', 'analytic_cursor',
                            'analytic_seen', 'resolved_analytics', 'analytic_warning'):
                    entries[str(doc.id)].pop(key, None)
                for line in entries[str(doc.id)].get('lines', []):
                    line.pop('_resolved_analytics', None)
    # Les référentiels sont relus si leur propre cache a expiré.
    fresh = 0 <= now - cache.get('_references_at', 0) < TTL
    return {'company_id': str(company), 'invoices': entries,
            'clients': deepcopy(cache.get('clients', {})) if fresh else {},
            'analytic_cache': deepcopy(cache.get('analytic_cache', {})) if fresh else {},
            '_references_at': cache.get('_references_at', now) if fresh else now}, len(entries)


def stamp_cache(documents, state, *, now=None):
    now = time() if now is None else now
    result = deepcopy(state)
    result.setdefault('_references_at', now)
    for doc in documents:
        entry = result.get('invoices', {}).get(str(doc.id), {})
        if entry.get('complete') and entry.get('analytics_complete') and not entry.get('error'):
            # Une simple réutilisation ne prolonge pas indéfiniment la durée du cache.
            entry.setdefault('_cached_at', now)
            entry['_fingerprint'] = fingerprint(doc)
    return result
