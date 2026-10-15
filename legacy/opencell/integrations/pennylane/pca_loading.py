"""Chargement PCA testable : factures clients, lignes paginées et reprise en mémoire."""
from copy import deepcopy
from dataclasses import replace
from datetime import date
from decimal import Decimal, InvalidOperation
from time import monotonic
from urllib.parse import quote
import pandas as pd
from .pca_filter import apply_pca_filter
from .pca_period_parser import parse_pca_line


def customer_documents(documents):
    result = []
    for doc in documents:
        endpoint = str(doc.raw.get('_pennylane_endpoint', '')).strip('/')
        if endpoint.startswith('supplier'):
            continue
        if endpoint in {'customer_documents', 'customer_invoices', 'customer_invoice'} or doc.document_type in {'customer_invoice', 'sales_invoice', 'outgoing_invoice', 'client_invoice'}:
            result.append(doc)
    return result


def invoice_lines(raw):
    for key in ('invoice_lines', 'invoiceLines', 'invoicelines', 'lines', 'items'):
        value = raw.get(key)
        if isinstance(value, list) and value:
            return value
        if isinstance(value, dict):
            for nested in ('data', 'items', 'results', 'lines'):
                if isinstance(value.get(nested), list) and value[nested]:
                    return value[nested]
    if 'invoicelines_detailslabel' in raw:
        return [raw]
    return []


def _analytic_code(value):
    if isinstance(value, dict):
        return str(value.get('analytical_code') or value.get('analytic_code') or value.get('code') or '').strip()
    return str(value or '').strip()


def _direct_analytic(line):
    return next((_analytic_code(line.get(key)) for key in
                 ('analytic_code', 'analytical_code', 'analytic') if _analytic_code(line.get(key))), '')


class _AnalyticBudget(Exception):
    pass


def _load_analytics(client, docs, state, calls, started, max_requests, max_seconds):
    """Complète l'analytique sans modifier les montants ni créer de colonne famille."""
    cache = state.setdefault('analytic_cache', {})
    def get(path, params=None):
        nonlocal calls
        if calls >= max_requests or monotonic()-started >= max_seconds:
            raise _AnalyticBudget()
        calls += 1
        return client.get(path, params=params or {})

    def detail(kind, value):
        value = value if isinstance(value, dict) else {'id': value}
        identity = value.get('id')
        if identity is None:
            return value
        path = '/' + kind + '/' + quote(str(identity), safe='')
        if path not in cache:
            response = get(path)
            if not isinstance(response, dict) or str(response.get('id')) != str(identity):
                raise ValueError('Référentiel analytique incompatible')
            cache[path] = response
        # Le détail fait autorité ; une référence partielle ne doit pas l'effacer.
        return {**value, **{k: v for k, v in cache[path].items() if v not in (None, '')}}

    def resolve(items):
        resolved = []
        for item in items:
            category = item.get('category') or ({'id': item['category_id']} if item.get('category_id') is not None else item)
            if not isinstance(category, dict):
                category = {'id': category}
            group = category.get('category_group')
            # Comme information/extract_invoices.py : le code métier est cat.label.
            if not str(category.get('label') or '').strip() or not group:
                category = detail('categories', category)
            group = category.get('category_group') or category.get('category_group_id')
            if isinstance(group, dict) and (group.get('label') or group.get('name')):
                group_name = _text(group)
            elif group:
                group_name = _text(detail('category_groups', group))
            else:
                group_name = ''
            resolved.append({'code': str(category.get('label') or '').strip(), 'group': group_name,
                             'weight': item.get('weight', category.get('weight'))})
        return resolved

    for doc in docs:
        entry = state['invoices'].get(str(doc.id), {})
        if not entry.get('complete') or entry.get('analytics_complete'):
            continue
        entry.setdefault('analytic_rows', [])
        entry.setdefault('analytic_cursor', None)
        entry.setdefault('analytic_seen', [])
        try:
            active_lines = [entry['lines'][i] for i in entry.get('_active_line_indices', range(len(entry['lines'])))]
            if not entry.get('analytic_pages_complete'):
                embedded = doc.raw.get('categories')
                if isinstance(embedded, list):
                    entry['analytic_rows'] = deepcopy(embedded)
                    entry['analytic_pages_complete'] = True
                elif all(_direct_analytic(line) for line in active_lines):
                    entry['analytic_pages_complete'] = True
                else:
                    while not entry.get('analytic_pages_complete'):
                        params = {'limit': 100}
                        if entry['analytic_cursor']:
                            params['cursor'] = entry['analytic_cursor']
                        payload = get('/customer_invoices/' + quote(str(doc.id), safe='') + '/categories', params)
                        items = payload if isinstance(payload, list) else next((payload[k] for k in ('items','data','results') if isinstance(payload,dict) and isinstance(payload.get(k),list)), None)
                        if items is None or any(not isinstance(item,dict) for item in items):
                            raise ValueError('Liste de catégories non reconnue')
                        cursor = payload.get('next_cursor') if isinstance(payload,dict) else None
                        if cursor and cursor in entry['analytic_seen']:
                            raise ValueError('Curseur analytique répété')
                        if isinstance(payload,dict) and payload.get('has_more') and not cursor:
                            raise ValueError('Pagination analytique incomplète')
                        entry['analytic_rows'].extend(deepcopy(items))
                        entry['analytic_cursor'] = cursor
                        if cursor:
                            entry['analytic_seen'].append(cursor)
                        else:
                            entry['analytic_pages_complete'] = True
            entry['resolved_analytics'] = resolve(entry['analytic_rows'])
            for line in active_lines:
                if isinstance(line.get('categories'), list):
                    line['_resolved_analytics'] = resolve(line['categories'])
            entry['analytics_complete'] = True
        except _AnalyticBudget:
            break
        except Exception as exc:
            # L'analytique absent reste non bloquant, mais n'est jamais inventé.
            entry['analytic_warning'] = (f"Analytique non récupéré ({type(exc).__name__}, "
                                         f"HTTP {getattr(exc, 'status_code', None)})")
            entry['analytics_complete'] = True
    return calls


def _select_analytic(line, header):
    direct = _direct_analytic(line)
    if direct:
        return direct, ''
    if header.get('_analytic_warning'):
        return '', header['_analytic_warning']
    allocations = line.get('_resolved_analytics', header.get('_resolved_analytics', []))
    if not allocations:
        return '', 'Aucune affectation analytique renvoyée par Pennylane pour cette facture/ligne'
    pnl = [a for a in allocations if a['group'].strip().casefold() in {'p&l', 'destination p&l'}]
    if len(pnl) == 1 and pnl[0]['code']:
        weight = pnl[0].get('weight')
        try:
            if weight is not None and Decimal(str(weight)) != Decimal('1'):
                return '', 'Répartition P&L partielle : affectation de ligne à valider'
        except InvalidOperation:
            return '', 'Poids analytique invalide'
        return pnl[0]['code'], ''
    if not pnl:
        families = ', '.join(sorted({a['group'] or '(non résolue)' for a in allocations}))
        return '', f'Aucune affectation P&L parmi les familles reçues : {families}'
    return '', ('Plusieurs affectations P&L : code de ligne à valider' if len(pnl)>1
                else 'Code analytique P&L absent ou non résolu')


def early_status(line, closing_date=None):
    parsed = parse_pca_line(line)
    if parsed['PCA_Period_Status'] != 'recognized' or parsed.get('PCA_Period_Conflict'):
        return 'candidate'  # Ambiguïté conservée pour le diagnostic, jamais exclue sans preuve.
    if parsed['PCA_Periodicity'] == 'monthly':
        return 'monthly'
    end = parsed.get('PCA_Date_Fin')
    if closing_date and end and end <= closing_date:
        return 'expired'
    return 'candidate'


def load_batch(client, documents, state=None, *, max_requests=20, max_seconds=40, closing_date=None):
    """Un lot borné ; pages brutes et curseurs restent disponibles pour reprise."""
    docs = customer_documents(documents)
    state = deepcopy(state) if state else {'invoices': {}}
    scope = str(getattr(getattr(client, 'settings', None), 'company_id', '') or '')
    if state.get('company_id', scope) != scope:
        raise ValueError('Société modifiée : recommencer l’extraction PCA')
    state['company_id'] = scope
    state.setdefault('clients', {})
    started, calls = monotonic(), 0
    for doc in docs:
        key = str(doc.id)
        entry = state['invoices'].setdefault(key, {'pages': [], 'lines': [], 'cursor': None, 'seen': [], 'complete': False, 'error': None})
        if entry['complete']:
            continue
        embedded = invoice_lines(doc.raw)
        if embedded and not entry['pages']:
            entry.update(lines=deepcopy(embedded), complete=True)
            continue
        while calls < max_requests and monotonic() - started < max_seconds:
            path = '/customer_invoices/' + quote(key, safe='') + '/invoice_lines'
            params = {'limit': 100}
            if entry['cursor'] is not None:
                params['cursor'] = entry['cursor']
            calls += 1
            try:
                payload = client.get(path, params=params)
                values = payload if isinstance(payload, list) else next((payload[k] for k in ('items', 'data', 'results') if isinstance(payload, dict) and isinstance(payload.get(k), list)), None)
                if values is None or any(not isinstance(v, dict) for v in values):
                    raise ValueError('Réponse sans liste de lignes reconnue')
                cursor = payload.get('next_cursor') if isinstance(payload, dict) else None
                if isinstance(payload, dict) and isinstance(payload.get('next'), dict):
                    cursor = cursor or payload['next'].get('cursor')
                if cursor in entry['seen'] and cursor is not None:
                    raise ValueError('Curseur répété : extraction incomplète')
                if isinstance(payload, dict) and payload.get('has_more') and not cursor:
                    raise ValueError('Pagination incomplète : curseur absent')
                entry['pages'].append(deepcopy(payload))
                entry['lines'].extend(deepcopy(values))
                entry['cursor'], entry['error'] = cursor, None
                if not cursor:
                    entry['complete'] = True
                    break
                entry['seen'].append(cursor)
            except Exception as exc:
                # Aucun corps HTTP ni secret dans le diagnostic utilisateur.
                entry['error'] = {'path': path, 'type': type(exc).__name__, 'http_status': getattr(exc, 'status_code', None)}
                return _result(docs, state, calls)
        if calls >= max_requests or monotonic() - started >= max_seconds:
            break
    # Qualifier les périodes avant les appels client/catégories.
    for doc in docs:
        entry = state['invoices'].get(str(doc.id), {})
        if not entry.get('complete'):
            continue
        active = [i for i, line in enumerate(entry['lines']) if early_status(line, closing_date) == 'candidate']
        was_skipped = entry.get('_enrichment_skipped', False)
        entry['_active_line_indices'] = active
        entry['_enrichment_skipped'] = not active
        if not active:
            entry['analytics_complete'] = True
            entry['customer_id'] = None
            continue
        if was_skipped:
            entry['analytics_complete'] = False
        # Le référentiel est mis en cache pour toute l'extraction, reprises incluses.
        reference = doc.raw.get('customer')
        customer_id = reference.get('id') if isinstance(reference, dict) else None
        entry['customer_id'] = str(customer_id) if customer_id is not None else None
        if customer_id is not None and not _customer_name(doc.raw):
            cache_key = str(customer_id)
            cached = state['clients'].get(cache_key)
            if not cached or cached.get('error'):
                if calls >= max_requests or monotonic() - started >= max_seconds:
                    continue
                path = '/customers/' + quote(cache_key, safe='')
                calls += 1
                try:
                    payload = client.get(path, params={})
                    if not isinstance(payload, dict) or str(payload.get('id')) != cache_key:
                        raise ValueError('Réponse client incompatible avec son identifiant')
                    state['clients'][cache_key] = {'name': _text(payload.get('name')).strip(), 'error': None}
                    entry['error'] = None
                except Exception as exc:
                    error = {'path': path, 'type': type(exc).__name__, 'http_status': getattr(exc, 'status_code', None)}
                    state['clients'][cache_key] = {'name': '', 'error': error}
                    entry['error'] = error
                    return _result(docs, state, calls)
    calls = _load_analytics(client, docs, state, calls, started, max_requests, max_seconds)
    return _result(docs, state, calls)


def load_all_batches(client, documents, state=None, *, max_requests=20, max_seconds=40, closing_date=None):
    """Enchaîne les lots automatiquement ; arrêt sur erreur ou absence de progrès.

    Chaque résultat permet à l'interface de sauvegarder la reprise et d'afficher
    l'avancement. Une erreur réseau n'est jamais réessayée en boucle.
    """
    docs = customer_documents(documents)
    def checkpoint(value):
        value = value or {}
        return (len(value.get('analytic_cache', {})),
                sum(len(v.get('analytic_rows', [])) + bool(v.get('analytic_pages_complete')) + bool(v.get('analytics_complete')) for v in value.get('invoices', {}).values()),
                len(value.get('clients', {})),
                sum(len(v.get('pages', [])) for v in value.get('invoices', {}).values()),
                sum(bool(v.get('complete')) for v in value.get('invoices', {}).values()))

    total_requests = 0
    while True:
        before = checkpoint(state)
        enriched, state, progress = load_batch(
            client, docs, state, max_requests=max_requests, max_seconds=max_seconds, closing_date=closing_date)
        total_requests += progress['requests']
        progress['total_requests'] = total_requests
        errors = any(v.get('error') for v in state['invoices'].values())
        stalled = bool(progress['pending']) and checkpoint(state) == before
        progress['stopped_reason'] = ('Erreur de lecture Pennylane' if errors else
                                      'Lecture arrêtée : aucun progrès détecté' if stalled else '')
        yield enriched, state, progress
        if not progress['pending'] or errors or stalled:
            return


def _result(docs, state, calls):
    enriched = []
    for doc in docs:
        entry = state['invoices'].get(str(doc.id), {})
        # Les pages partielles ne sont jamais chargées dans la grille.
        customer = state.get('clients', {}).get(entry.get('customer_id'), {})
        needs_customer = entry.get('customer_id') and not _customer_name(doc.raw)
        if entry.get('complete') and entry.get('analytics_complete') and (not needs_customer or (customer and not customer.get('error'))):
            enriched.append(replace(doc, raw={**doc.raw, 'invoice_lines': entry['lines'],
                                             '_resolved_analytics': entry.get('resolved_analytics', []),
                                             '_analytic_warning': entry.get('analytic_warning', ''),
                                             '_resolved_customer_name': customer.get('name', '')}))
    return enriched, state, {'customers': len(docs), 'processed': len(enriched), 'pending': len(docs)-len(enriched), 'requests': calls}


def _text(value):
    if isinstance(value, dict):
        return str(value.get('name') or value.get('label') or '')
    return str(value or '')


def _customer_name(header):
    return _text(header.get('customer_name') or header.get('_resolved_customer_name')
                 or header.get('customer') or header.get('client')).strip()


def _line_amount(line, header):
    """HT de ligne uniquement. Aucune devise implicite ni reprise du total facture."""
    currency = _text(line.get('currency') or header.get('currency')).upper().strip()
    keys = ('currency_amount_before_tax', 'amount_excl_tax', 'line_amount_excl_tax', 'net_amount')
    present = [key for key in keys if line.get(key) not in (None, '')]
    evidence = {key: line[key] for key in (*keys, 'amount', 'tax', 'currency_amount', 'currency_tax', 'raw_currency_unit_price') if key in line}
    source = present[0] if present else ''
    reason = ''
    value = None
    try:
        values = [Decimal(str(line[key]).replace(' ', '').replace(',', '.')) for key in present]
        if not values:
            reason = 'HT de ligne absent : total TTC et prix unitaire non substituables'
        elif any(not v.is_finite() for v in values):
            reason = 'HT de ligne non fini'
        elif max(values) - min(values) > Decimal('0.01'):
            reason = 'Champs HT de ligne contradictoires'
        elif currency != 'EUR':
            reason = 'Devise absente ou non EUR : conversion comptable à valider'
        else:
            value = values[0]
            # Contrôle en devise, seulement si les deux champs TTC/TVA existent.
            if all(line.get(k) not in (None, '') for k in ('currency_amount', 'currency_tax')):
                total, tax = (Decimal(str(line[k])) for k in ('currency_amount', 'currency_tax'))
                if not total.is_finite() or not tax.is_finite() or abs(value - (total-tax)) > Decimal('0.01'):
                    reason, value = 'HT incohérent avec TTC moins TVA de la ligne', None
    except (InvalidOperation, ValueError):
        reason, value = 'HT de ligne ou contrôle TTC/TVA invalide', None
    return value, currency, source, evidence, reason


def quarantine_table(audit):
    """Projection lisible sans perdre les champs bruts dans le rapport détaillé."""
    records = []
    for row in audit.get('quarantine', []):
        label = next((row.get(k) for k in ('invoicelines_detailslabel', 'details_label', 'label', 'description') if row.get(k)), '')
        records.append({'N° facture': row.get('N° facture'), 'Libellé': label,
                        'Client': row.get('Client'), 'Montant HT': str(row['Montant HT']) if row.get('Montant HT') is not None else '',
                        'Devise': row.get('Devise'), 'Champ HT': row.get('Champ HT'),
                        'Montants reçus': str(row.get('Montants reçus', {})),
                        'Motif': row.get('PCA_Eligibility_Reason'), 'Source': row.get('Source')})
    return pd.DataFrame(records)


def map_lines(documents, closing_date=None):
    candidates, warnings, analytic_issues, expired = [], [], [], []
    for doc in customer_documents(documents):
        header = doc.raw
        for position, line in enumerate(invoice_lines(header), 1):
            status = early_status(line, closing_date)
            if status == 'expired':
                expired.append({'N° facture': header.get('invoice_number') or doc.id,
                                'Ligne': position, 'Libellé': next((line.get(k) for k in ('invoicelines_detailslabel', 'details_label', 'label', 'description') if line.get(k)), ''),
                                'Date début': parse_pca_line(line)['PCA_Date_Debut'],
                                'Date fin': parse_pca_line(line)['PCA_Date_Fin'],
                                'Clôture': closing_date,
                                'Motif': 'Période terminée à la clôture : aucun PCA restant',
                                'source': dict(line)})
                continue
            # Le libellé et le montant proviennent exclusivement de la ligne.
            amount, currency, amount_source, evidence, amount_error = _line_amount(line, header)
            analytic_code, analytic_warning = _select_analytic(line, header) if status == 'candidate' else ('', '')
            if analytic_warning:
                analytic_issues.append({'N° facture': header.get('invoice_number') or doc.id,
                                       'Client': _customer_name(header), 'Ligne': position,
                                       'Motif': analytic_warning})
                warnings.append(f'Facture {header.get("invoice_number") or doc.id}, ligne {position} : {analytic_warning}.')
            candidate = dict(line)
            candidate.update({'Client': _customer_name(header),
                              'N° facture': header.get('invoice_number') or header.get('number') or doc.id,
                              'Montant HT': amount, 'Devise': currency, 'Champ HT': amount_source,
                              'Montants reçus': evidence, 'Erreur HT': amount_error,
                              'Code analytique': analytic_code,
                              'Compte': _text(line.get('account_number') or line.get('account')) or '706',
                              'Source': f'Pennylane : {doc.id} / ligne {line.get("id", position)}', 'Ligne fichier': position})
            if closing_date:
                issued = header.get('date') or header.get('invoice_date')
                try:
                    if date.fromisoformat(str(issued)[:10]) > closing_date:
                        warnings.append(f'Facture {candidate["N° facture"]} émise après la clôture : contrôle comptable requis.')
                except ValueError:
                    warnings.append(f'Facture {candidate["N° facture"]} : date d’émission non vérifiée.')
            candidates.append(candidate)
    classified = apply_pca_filter(candidates)
    eligible, quarantine = [], list(classified.quarantine_rows)
    for row in quarantine:
        details = [row['PCA_Eligibility_Reason']]
        if not row.get('Client'):
            details.append('Nom client non résolu dans le référentiel')
        if row.get('Erreur HT'):
            details.append(row['Erreur HT'])
        row['PCA_Eligibility_Reason'] = ' ; '.join(dict.fromkeys(details))
    for row in classified.eligible_rows:
        try:
            amount = Decimal(str(row['Montant HT']).replace(' ', '').replace(',', '.'))
            if not amount.is_finite():
                raise ValueError('montant non fini')
        except (InvalidOperation, ValueError):
            quarantine.append({**row, 'PCA_Eligibility_Reason': 'Montant HT de ligne absent ou invalide'})
            continue
        eligible.append({**row, 'Montant HT': amount, 'Date début': row['PCA_Date_Debut'], 'Date fin': row['PCA_Date_Fin']})
    counts = {'lines': len(candidates) + len(expired), 'eligible': len(eligible), 'monthly_excluded': len(classified.excluded_rows), 'quarantine': len(quarantine), 'expired_excluded': len(expired)}
    audit = {'excluded': list(classified.excluded_rows), 'quarantine': quarantine,
             'analytic_issues': analytic_issues, 'expired': expired}
    return pd.DataFrame(eligible), list(dict.fromkeys(warnings)), counts, audit


def pca_period_diagnostic(report):
    """Synthèse des preuves de période, indépendante du nom et du mois de facture."""
    from collections import Counter
    reasons = Counter()
    for row in report.get('quarantine', []):
        if row.get('PCA_Period_Status') != 'recognized':
            reason = row.get('PCA_Period_Reason') or 'Période non déterminée'
        else:
            reason = row.get('PCA_Eligibility_Reason') or 'Champ obligatoire non exploitable'
        reasons[reason] += 1
    return pd.DataFrame([{'Motif': reason, 'Nombre de lignes': count}
                         for reason, count in reasons.most_common()],
                        columns=['Motif', 'Nombre de lignes'])


def pca_empty_message(report, closing_date):
    """Absence de résultat ne signifie pas absence de PCA parmi les périodes inconnues."""
    message = (f"Aucune ligne PCA calculable au {closing_date:%d/%m/%Y} dans les données reçues. "
               f"{report.get('monthly_excluded', 0)} ligne(s) mensuelle(s) exclue(s), "
               f"{report.get('expired_excluded', 0)} période(s) terminée(s) à cette clôture, "
               f"{report.get('quarantine', 0) if isinstance(report.get('quarantine'), int) else len(report.get('quarantine', []))} ligne(s) en quarantaine. ")
    if report.get('quarantine'):
        message += ("Les lignes en quarantaine ne permettent pas de conclure qu'il n'existe aucun PCA. "
                    "Consultez les motifs ci-dessus. Complétez les dates de prestation dans les lignes Pennylane, "
                    "puis relancez l'extraction avec « Relire tous les détails Pennylane ». "
                    "Vérifiez également la société connectée et le périmètre des factures.")
    else:
        message += "Les lignes reçues sont mensuelles ou ne présentent plus de prestation future à cette clôture."
    return message
