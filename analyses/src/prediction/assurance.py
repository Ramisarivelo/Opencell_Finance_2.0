"""Preuves de disponibilite, montants et artefacts avant publication.

Un export historique importe aujourd'hui ne prouve jamais sa disponibilite
dans le passe. Les instantanes sont immuables et horodates a leur capture.
"""
from pathlib import Path
from datetime import datetime, timezone
from hashlib import sha256
import importlib.metadata
import json
import platform
import numpy as np
import pandas as pd


def digest(path):
    h = sha256()
    with Path(path).open('rb') as f:
        for part in iter(lambda: f.read(1024 * 1024), b''):
            h.update(part)
    return h.hexdigest()


def capture_snapshot(frame, directory, source):
    """Capture observee maintenant; aucune possibilite de l'antidater."""
    required = {'Invoice_ID', 'Invoice_Date', 'Date_Paid', 'End_Customer'}
    if not required <= set(frame):
        raise ValueError('Colonnes snapshot absentes : ' + str(sorted(required - set(frame))))
    if frame.Invoice_ID.isna().any() or frame.Invoice_ID.duplicated().any():
        raise ValueError('Snapshot : identifiants absents ou non uniques.')
    now = datetime.now(timezone.utc)
    path = Path(directory) / now.strftime('%Y%m%dT%H%M%S%fZ')
    path.mkdir(parents=True, exist_ok=False)
    frame.to_parquet(path / 'invoices.parquet', index=False)
    meta = {'observed_at': now.isoformat(), 'source': str(source), 'rows': len(frame),
            'sha256': digest(path / 'invoices.parquet')}
    (path / 'snapshot.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
    return path


def history_asof(directory, cutoff):
    """Dernier instantane effectivement capture avant la fin du jour choisi."""
    limit = pd.Timestamp(cutoff, tz='UTC').normalize() + pd.Timedelta(days=1)
    candidates = []
    for path in Path(directory).glob('*/snapshot.json'):
        m = json.loads(path.read_text(encoding='utf-8'))
        if pd.Timestamp(m['observed_at']) < limit:
            candidates.append((pd.Timestamp(m['observed_at']), path, m))
    if not candidates:
        raise ValueError('Aucun snapshot observe avant cette cloture; disponibilite non prouvee.')
    _, path, m = max(candidates, key=lambda v: v[0])
    data = path.parent / 'invoices.parquet'
    if digest(data) != m['sha256']:
        raise ValueError('Integrite du snapshot invalide.')
    return pd.read_parquet(data), m


def verified_amounts(lines):
    """Somme par identifiant de ligne stable, apres repetition des periodes.

    Entree deja filtree sur un scenario et sur TransType=Invoice. Une ligne
    sans identifiant, repetee dans une meme periode, ou dont le montant change
    reste bloquee; aucune deduplication par montant.
    """
    required = {'Invoice ID', 'Invoice Line ID', 'Period', 'Base Amount Ex VAT'}
    if not required <= set(lines):
        raise ValueError('Colonnes de reconciliation absentes : ' + str(required - set(lines)))
    results = []
    for invoice, group in lines.groupby('Invoice ID', dropna=False):
        ids = group['Invoice Line ID'].astype('string').str.strip()
        money = pd.to_numeric(group['Base Amount Ex VAT'], errors='coerce')
        reasons = []
        if pd.isna(invoice) or not str(invoice).strip(): reasons.append('missing_invoice_id')
        if ids.isna().any() or ids.str.lower().isin(['', 'na', 'none', 'null', 'nan']).any():
            reasons.append('missing_stable_line_id')
        if not np.isfinite(money).all(): reasons.append('invalid_amount')
        g = group.assign(_line=ids, _amount=money)
        if g['Period'].isna().any(): reasons.append('missing_period')
        if g.duplicated(['_line', 'Period']).any(): reasons.append('ambiguous_line_period')
        if g.groupby('_line')['_amount'].nunique().gt(1).any(): reasons.append('amount_changes_across_periods')
        value = float(g.drop_duplicates('_line')['_amount'].sum()) if not reasons else np.nan
        results.append({'Invoice_ID': invoice, 'Verified_Amount': value,
                        'Amount_Verified': not reasons, 'Amount_Issues': ';'.join(reasons)})
    return pd.DataFrame(results)


def make_manifest(root, files, parameters):
    root = Path(root).resolve()
    return {'created_at': datetime.now(timezone.utc).isoformat(), 'python': platform.python_version(),
            'files': {str(Path(p).resolve().relative_to(root)): digest(p) for p in files},
            'dependencies': {p: importlib.metadata.version(p) for p in
                             ['numpy', 'pandas', 'scipy', 'lifelines', 'scikit-learn']},
            'parameters': parameters}


def verify_manifest(root, manifest):
    root = Path(root).resolve()
    for name, expected in manifest.get('files', {}).items():
        path = (root / name).resolve()
        if not path.is_relative_to(root) or not path.is_file() or digest(path) != expected:
            raise ValueError('Artefact absent ou modifie : ' + name)
    if not manifest.get('files'):
        raise ValueError('Manifeste vide.')
    for package, version in manifest.get('dependencies', {}).items():
        if importlib.metadata.version(package) != version:
            raise ValueError('Version de dependance incompatible : ' + package)
    return True


def paired_client_ci(frame, model='error', reference='baseline_error', repeats=1000):
    """IC de MAE modele - baseline, bootstrap de clients, poids par facture."""
    d = frame[['Customer', model, reference]].dropna().copy()
    d['delta'] = d[model] - d[reference]
    by = d.groupby('Customer').delta.agg(['sum', 'count'])
    if len(by) < 2:
        return [None, None]
    rng = np.random.default_rng(2026)
    idx = rng.integers(0, len(by), size=(repeats, len(by)))
    vals = by['sum'].to_numpy()[idx].sum(axis=1) / by['count'].to_numpy()[idx].sum(axis=1)
    return np.quantile(vals, [.025, .975]).tolist()


def promotion_gate(evidence):
    """Tous les criteres sont necessaires. Seuils techniques provisoires explicites."""
    checks = {
        'snapshot_availability': evidence.get('snapshot_availability') is True,
        'amounts_reconciled': evidence.get('amounts_reconciled') is True,
        'independent_validation': evidence.get('independent_validation') is True,
        'mae_gain_at_least_2pct': evidence.get('gain_pct', -np.inf) >= 2,
        'winning_folds_at_least_60pct': evidence.get('fold_win_rate', -np.inf) >= .6,
        'paired_ci_excludes_zero': evidence.get('ci_upper', np.inf) < 0,
        'survival_noninferior': evidence.get('survival_noninferior') is True,
        'manifest_verified': evidence.get('manifest_verified') is True,
    }
    return {'allowed': all(checks.values()), 'checks': checks,
            'blocking_reasons': [k for k, v in checks.items() if not v]}


def load_verified_predictions(directory, root):
    """Contrat d'integration : ne charge aucun resultat non valide ou obsolete."""
    directory = Path(directory)
    manifest = json.loads((directory / 'manifest.json').read_text(encoding='utf-8'))
    verify_manifest(root, manifest)
    gate_path = directory / 'publication_gate.json'
    relative = str(gate_path.resolve().relative_to(Path(root).resolve()))
    if relative not in manifest['files']:
        raise ValueError('Decision de publication non couverte par le manifeste.')
    gate = json.loads(gate_path.read_text(encoding='utf-8'))
    if not gate.get('allowed'):
        raise ValueError('Publication bloquee : ' + ', '.join(gate.get('blocking_reasons', [])))
    target = directory / 'current_predictions.csv'
    if str(target.resolve().relative_to(Path(root).resolve())) not in manifest['files']:
        raise ValueError('Predictions non couvertes par le manifeste.')
    return pd.read_csv(target)
