"""Publication SharePoint et suivi Power BI, sans écriture Pennylane."""
import hashlib
import json
import os
from datetime import datetime, timezone
from urllib.parse import urlparse, unquote, quote
from uuid import UUID, uuid4

import requests
from dotenv import dotenv_values
from opencell.billing.resources import PROJECT_ROOT, user_data_directory
from .pennylane.overdue import EXPECTED, validate_edits
from .overdue_cloud_workbook import prepare_workbook, canonical, KEYS

GRAPH = 'https://graph.microsoft.com/v1.0'
PBI = 'https://api.powerbi.com/v1.0/myorg'
MAX_FILE = 50 * 1024 * 1024


def configuration():
    env = {**dotenv_values(PROJECT_ROOT / '.env'), **os.environ}
    names = ['TENANT_ID', 'CLIENT_ID', 'CLIENT_SECRET', 'POWERBI_WORKSPACE_ID',
             'POWERBI_DATASET_ID', 'PENNYLANE_COMPANY_ID']
    missing = [n for n in names if not env.get(n)]
    if missing:
        raise ValueError('Configuration manquante : ' + ', '.join(missing))
    config = {n: env[n] for n in names}
    for n in ('TENANT_ID', 'CLIENT_ID', 'POWERBI_WORKSPACE_ID', 'POWERBI_DATASET_ID'):
        config[n] = str(UUID(config[n]))
    config['source_url'] = env.get('OVERDUE_SHAREPOINT_SOURCE_URL', '').strip()
    config['sheet'] = env.get('OVERDUE_SHAREPOINT_SHEET', 'overdue_invoices').strip()
    config['verify_table'] = env.get('OVERDUE_POWERBI_VERIFY_TABLE', 'Fact_Revenue').strip()
    return config


class CloudClient:
    def __init__(self, config):
        self.config = config
        self.tokens = {}
        self.base = PBI + '/groups/' + config['POWERBI_WORKSPACE_ID'] + '/datasets/' + config['POWERBI_DATASET_ID']

    def request(self, method, url, *, resource=None, **kwargs):
        headers = dict(kwargs.pop('headers', {}))
        try:
            if resource:
                if resource not in self.tokens:
                    c = self.config
                    response = requests.post('https://login.microsoftonline.com/' + c['TENANT_ID'] + '/oauth2/v2.0/token',
                        data={'client_id': c['CLIENT_ID'], 'client_secret': c['CLIENT_SECRET'],
                              'grant_type': 'client_credentials', 'scope': resource + '/.default'}, timeout=30)
                    if not response.ok:
                        raise ValueError(f'Authentification Microsoft refusée (HTTP {response.status_code}).')
                    self.tokens[resource] = response.json()['access_token']
                headers['Authorization'] = 'Bearer ' + self.tokens[resource]
            response = requests.request(method, url, headers=headers, timeout=60, **kwargs)
        except requests.RequestException as exc:
            raise ValueError('Communication Microsoft interrompue ; vérifier l’état avant de relancer.') from exc
        if not response.ok:
            if response.status_code == 412:
                raise ValueError('Le fichier SharePoint a changé depuis l’aperçu. Refaire la comparaison.')
            raise ValueError(f'Appel Microsoft refusé (HTTP {response.status_code}). Vérifier droits, verrouillage et disponibilité.')
        return response

    def graph(self, method, path, **kwargs):
        return self.request(method, GRAPH + path, resource='https://graph.microsoft.com', **kwargs)

    def powerbi(self, method, path, **kwargs):
        return self.request(method, self.base + path, resource='https://analysis.windows.net/powerbi/api', **kwargs)

    def source(self):
        sources = self.powerbi('GET', '/datasources').json().get('value', [])
        urls = [s.get('connectionDetails', {}).get('url', '') for s in sources]
        url = self.config['source_url']
        if not url:
            candidates = list(set(u for u in urls if unquote(urlparse(u).path).rsplit('/', 1)[-1].lower() == 'revenue.xlsx'))
            if len(candidates) != 1:
                raise ValueError('Source Revenue.xlsx absente ou ambiguë : renseigner OVERDUE_SHAREPOINT_SOURCE_URL.')
            url = candidates[0]
        normalize = lambda u: unquote(u).rstrip('/').casefold()
        if normalize(url) not in [normalize(u) for u in urls]:
            raise ValueError('Le fichier configuré ne figure pas dans les sources du modèle Power BI.')
        parsed = urlparse(url)
        parts = unquote(parsed.path).strip('/').split('/')
        if parsed.scheme != 'https' or not (parsed.hostname or '').endswith('.sharepoint.com') or parsed.query:
            raise ValueError('URL SharePoint HTTPS directe attendue.')
        if len(parts) < 4 or parts[0] not in ('sites', 'teams'):
            raise ValueError('Chemin de site SharePoint non pris en charge.')
        site = self.graph('GET', '/sites/' + parsed.hostname + ':/' + quote('/'.join(parts[:2]), safe='/')).json()
        drives = []
        endpoint = '/sites/' + quote(site['id'], safe='') + '/drives'
        visited = set()
        while endpoint:
            if endpoint in visited:
                raise ValueError('Pagination Graph répétée.')
            visited.add(endpoint)
            payload = self.graph('GET', endpoint).json()
            drives.extend(payload.get('value', []))
            nxt = payload.get('@odata.nextLink')
            if nxt and not nxt.startswith(GRAPH + '/'):
                raise ValueError('Pagination Graph inattendue.')
            endpoint = nxt[len(GRAPH):] if nxt else None
        matches = [d for d in drives if d.get('webUrl') and normalize(url).startswith(normalize(d['webUrl']) + '/')]
        if len(matches) != 1:
            raise ValueError('Bibliothèque SharePoint absente ou ambiguë.')
        drive = matches[0]
        relative = unquote(parsed.path)[len(unquote(urlparse(drive['webUrl']).path).rstrip('/')) + 1:]
        item = self.graph('GET', '/drives/' + quote(drive['id'], safe='') + '/root:/' + quote(relative, safe='/')).json()
        if item.get('size', 0) > MAX_FILE or not item.get('eTag'):
            raise ValueError('Fichier trop volumineux ou version SharePoint absente.')
        return url, drive['id'], item

    def download(self, drive, item):
        response = self.graph('GET', '/drives/' + quote(drive, safe='') + '/items/' + quote(item['id'], safe='') + '/content', allow_redirects=False)
        if response.status_code in (301, 302, 303, 307, 308):
            url = response.headers['Location']
            if urlparse(url).scheme != 'https':
                raise ValueError('Redirection non sécurisée.')
            response = self.request('GET', url)  # URL préauthentifiée, sans jeton Graph.
        if len(response.content) > MAX_FILE:
            raise ValueError('Fichier trop volumineux.')
        return response.content

    def upload(self, plan):
        path = '/drives/' + quote(plan['drive'], safe='') + '/items/' + quote(plan['item'], safe='')
        session = self.graph('POST', path + '/createUploadSession', headers={'If-Match': plan['etag']},
            json={'item': {'@microsoft.graph.conflictBehavior': 'replace'}}).json()
        url = session['uploadUrl']
        if urlparse(url).scheme != 'https':
            raise ValueError('URL de transfert non sécurisée.')
        size = len(plan['content'])
        if size > MAX_FILE:
            raise ValueError('Classeur modifié trop volumineux.')
        response = self.request('PUT', url, data=plan['content'], headers={
            'Content-Length': str(size), 'Content-Range': f'bytes 0-{size-1}/{size}'})
        if response.status_code not in (200, 201):
            raise ValueError('Transfert SharePoint non finalisé ; vérifier avant de relancer.')
        return response.json()

    def start_refresh(self):
        response = self.powerbi('POST', '/refreshes', json={})
        if response.status_code != 202:
            raise ValueError('Actualisation non acceptée.')
        location = response.headers.get('Location', '')
        request_id = location.rstrip('/').rsplit('/', 1)[-1] if location else response.headers.get('x-ms-request-id')
        if not request_id:
            raise ValueError('Actualisation demandée, mais identifiant absent : vérifier Power BI Service.')
        return request_id

    def refresh_status(self, request_id):
        history = self.powerbi('GET', '/refreshes?$top=60').json().get('value', [])
        found = next((r for r in history if str(r.get('requestId')) == request_id), None)
        return found.get('status', 'Unknown') if found else 'Unknown'

    def verify(self, rows):
        table = "'" + self.config['verify_table'].replace("'", "''") + "'"
        literal = lambda s: '"' + str(s).replace('"', '""') + '"'
        for start in range(0, len(rows), 50):
            batch = rows[start:start+50]
            keys = ','.join('(' + literal(r[KEYS[0]]) + ',' + literal(r[KEYS[1]]) + ')' for r in batch)
            query = f'EVALUATE SELECTCOLUMNS(FILTER({table}, ({table}[Invoice ID] & "", {table}[Invoice Line ID] & "") IN {{{keys}}}), "Invoice", {table}[Invoice ID] & "", "Line", {table}[Invoice Line ID] & "", "Expected", FORMAT({table}[Date payment expected], "yyyy-MM-dd"))'
            payload = self.powerbi('POST', '/executeQueries', json={'queries': [{'query': query}]}).json()
            results = payload.get('results', [])
            if payload.get('error') or len(results) != 1 or results[0].get('error'):
                raise ValueError('Vérification DAX incomplète.')
            observed = {}
            for row in results[0].get('tables', [{}])[0].get('rows', []):
                observed.setdefault((str(row['[Invoice]']), str(row['[Line]'])), set()).add(row.get('[Expected]'))
            for row in batch:
                if observed.get((row[KEYS[0]], row[KEYS[1]])) != {row[EXPECTED]}:
                    raise ValueError(f'Date non confirmée dans Power BI pour {row[KEYS[0]]} / {row[KEYS[1]]}. Vérifier la jointure Power Query.')
        return True


def fingerprint(frame):
    return hashlib.sha256(frame.to_json(date_format='iso').encode()).hexdigest()


def state_path(config, company):
    identity = '|'.join(str(config[k]) for k in ('POWERBI_WORKSPACE_ID', 'POWERBI_DATASET_ID')) + '|' + str(company)
    return user_data_directory() / 'overdue' / 'cloud' / hashlib.sha256(identity.encode()).hexdigest()[:20] / 'last_publication.json'


def write_state(path, state):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(uuid4().hex + '.tmp')
    temp.write_text(json.dumps(state, ensure_ascii=False), encoding='utf-8')
    os.replace(temp, path)


def prepare(client, original, edited, snapshot):
    frame = validate_edits(original, edited)
    if frame.empty:
        raise ValueError('Aucune ligne à publier.')
    if str(snapshot['company_id']) != str(client.config['PENNYLANE_COMPANY_ID']):
        raise ValueError('Société extraite différente de la société configurée.')
    url, drive, item = client.source()
    content = client.download(drive, item)
    latest = client.graph('GET', '/drives/' + quote(drive, safe='') + '/items/' + quote(item['id'], safe='')).json()
    if latest.get('eTag') != item['eTag']:
        raise ValueError('Source modifiée pendant sa lecture. Recommencer.')
    updated, counts, preview = prepare_workbook(content, frame, client.config['sheet'])
    rows = [{c: canonical(c, r[c]) for c in [*KEYS, EXPECTED]} for r in frame.to_dict('records')]
    return dict(url=url, drive=drive, item=item['id'], etag=item['eTag'], content=updated, original=content,
                counts=counts, preview=preview, rows=rows, fingerprint=fingerprint(frame), company=str(snapshot['company_id']),
                workspace=client.config['POWERBI_WORKSPACE_ID'], dataset=client.config['POWERBI_DATASET_ID'])


def publish(client, plan):
    config = client.config
    if (plan['workspace'], plan['dataset'], plan['company']) != (config['POWERBI_WORKSPACE_ID'], config['POWERBI_DATASET_ID'], str(config['PENNYLANE_COMPANY_ID'])):
        raise ValueError('Contexte modifié ; refaire la préparation.')
    path = state_path(config, plan['company'])
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = path.with_suffix('.lock')
    try:
        handle = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError as exc:
        raise ValueError('Publication déjà en cours.') from exc
    try:
        os.close(handle)
        if path.exists():
            previous = json.loads(path.read_text(encoding='utf-8'))
            if previous.get('status') == 'refresh_pending' and previous.get('request_id'):
                if client.refresh_status(previous['request_id']) not in ('Completed', 'Failed', 'Disabled', 'Cancelled'):
                    raise ValueError('Une actualisation précédente est encore en cours. Vérifiez son résultat avant de publier.')
        state = dict(status='prepared', source=plan['url'], rows=plan['rows'], counts=plan['counts'], request_id=None)
        write_state(path, state)
        if plan['counts']['added_rows'] or plan['counts']['updated_rows']:
            backup = path.parent / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S') + '-' + uuid4().hex[:8] + '.xlsx')
            backup.write_bytes(plan['original'])
            state['backup'] = str(backup)
            state['status'] = 'upload_started'
            write_state(path, state)
            client.upload(plan)
        else:
            # Si la source et les dates du modèle concordent déjà, aucune actualisation.
            try:
                client.verify(plan['rows'])
            except ValueError:
                pass
            else:
                state['status'] = 'verified'
                write_state(path, state)
                return state
        state['status'] = 'source_saved'
        write_state(path, state)
        state['request_id'] = client.start_refresh()
        state['status'] = 'refresh_pending'
        write_state(path, state)
        return state
    finally:
        lock.unlink(missing_ok=True)


def check_publication(client, company):
    path = state_path(client.config, company)
    if not path.exists():
        raise ValueError('Aucune publication à vérifier.')
    state = json.loads(path.read_text(encoding='utf-8'))
    if not state.get('request_id'):
        return state
    status = client.refresh_status(state['request_id'])
    if status == 'Completed':
        client.verify(state['rows'])
        state['status'] = 'verified'
    elif status in ('Failed', 'Disabled', 'Cancelled'):
        state['status'] = 'refresh_failed'
    else:
        state['status'] = 'refresh_pending'
    write_state(path, state)
    return state
