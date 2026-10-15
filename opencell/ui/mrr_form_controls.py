"""Contrôles communs des saisies et des sélections dépendantes MRR/PS."""
import re
import unicodedata
import streamlit as st
from streamlit.components.v2 import component


_FILTER_JS = r"""
function clean(value, kind) {
    const code = kind === 'SU' || kind === 'PS';
    let out = '', depth = 0;
    for (const c of value.normalize('NFC')) {
        if (code) {
            if (!/[A-Za-z0-9_-]/.test(c)) continue;
        } else {
            const letter = /\p{L}/u.test(c), digit = /\p{Nd}/u.test(c);
            if (!(letter || (kind !== 'client' && digit) || " -’'&.()/".includes(c) || (kind === 'products' && c === ','))) continue;
            const segment = kind === 'products' ? out.split(',').at(-1).trim() : out.trim();
            if (!segment && !(letter || (kind !== 'client' && digit) || c === ' ')) continue;
            if (c === ')') { if (!depth) continue; depth--; }
            if (c === '(') depth++;
        }
        out += c;
    }
    return code && !(kind.startsWith(out) || out.startsWith(kind)) ? '' : out;
}
export default function({data, parentElement}) {
    // Limité au conteneur du champ créé par live_text, jamais aux autres pages.
    const scope = parentElement.closest('.' + CSS.escape(data.scope));
    if (!scope) return;
    const note = parentElement.querySelector('small');
    let timer;
    const hint = () => { note.textContent = 'Caractère non autorisé.';
        clearTimeout(timer); timer = setTimeout(() => { note.textContent = ''; }, 2000); };
    const isField = e => e.target instanceof HTMLInputElement && e.target.type === 'text';
    const before = e => {
        if (!isField(e) || e.isComposing || !e.data || !e.inputType.startsWith('insert')) return;
        const el = e.target, a = el.selectionStart, b = el.selectionEnd;
        const next = el.value.slice(0,a) + e.data + el.value.slice(b);
        if (clean(next, data.kind) !== next) { e.preventDefault(); hint(); }
    };
    const input = e => {
        if (!isField(e) || e.isComposing) return;
        const el = e.target, original = el.value, pos = el.selectionStart;
        const filtered = clean(original, data.kind);
        if (original !== filtered) {
            // Capture avant React : collage et saisies mobiles ne valident que le texte filtré.
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, filtered);
            const cursor = clean(original.slice(0,pos), data.kind).length;
            el.setSelectionRange(cursor,cursor); hint();
        }
    };
    const paste = e => {
        if (!isField(e)) return;
        const el=e.target, text=e.clipboardData.getData('text');
        const next=el.value.slice(0,el.selectionStart)+text+el.value.slice(el.selectionEnd);
        if (clean(next,data.kind) !== next) {
            e.preventDefault();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,clean(next,data.kind));
            el.dispatchEvent(new Event('input',{bubbles:true})); hint();
        }
    };
    scope.addEventListener('beforeinput',before,true);
    scope.addEventListener('input',input,true);
    scope.addEventListener('paste',paste,true);
    return () => { clearTimeout(timer); scope.removeEventListener('beforeinput',before,true);
        scope.removeEventListener('input',input,true); scope.removeEventListener('paste',paste,true); };
}
"""
def _input_filter(**kwargs):
    # Enregistrement dans le runtime actif (également lors d’un redémarrage).
    renderer = component('opencell_mrr_input_filter', html='<small aria-live="polite"></small>',
        css='small {font-size:12px;color:var(--st-text-color);opacity:.7;}',
        js=_FILTER_JS, isolate_styles=False)
    return renderer(**kwargs)


def filter_characters(value, kind):
    """Même filtrage côté serveur pour les collages et clients sans JavaScript."""
    result = ''
    depth = 0
    for c in unicodedata.normalize('NFC', str(value)):
        if kind in ('SU', 'PS'):
            if c not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-':
                continue
        else:
            if not (c.isalpha() or (kind != 'client' and c.isdecimal()) or c in " -’'&.()/" or (kind == 'products' and c == ',')):
                continue
            segment = result.rsplit(',', 1)[-1].strip() if kind == 'products' else result.strip()
            if not segment and not (c.isalpha() or (kind != 'client' and c.isdecimal()) or c == ' '):
                continue
            if c == ')':
                if not depth:
                    continue
                depth -= 1
            if c == '(':
                depth += 1
        result += c
    if kind in ('SU', 'PS') and not (kind.startswith(result) or result.startswith(kind)):
        return ''
    return result


def project_code(value, prefix):
    code = str(value or '').strip()
    if not code or not code.startswith(prefix):
        raise ValueError(f'Le code projet est obligatoire et doit commencer par {prefix}.')
    if not re.fullmatch(prefix + r"[A-Za-z0-9_-]*[A-Za-z0-9]", code):
        raise ValueError(f'Code projet {prefix} : lettres, chiffres, tirets et underscores uniquement, avec un suffixe non vide.')
    return code


def business_name(value, label, *, digits=False, optional=False):
    """Valide une saisie sans effacer silencieusement les caractères incorrects."""
    raw = '' if value is None else str(value)
    if any(unicodedata.category(c).startswith('C') for c in raw):
        raise ValueError(f'{label} : caractères de contrôle interdits.')
    text = unicodedata.normalize('NFC', raw).strip()
    if not text and optional:
        return ''
    if not text or not any(c.isalpha() for c in text):
        raise ValueError(f'{label} : un nom contenant des lettres est obligatoire.')
    if not digits and any(c.isnumeric() for c in text):
        raise ValueError(f'{label} : les chiffres ne sont pas autorisés.')
    allowed = " -’'&.()/"
    if any(not (c.isalpha() or (digits and c.isdecimal()) or c in allowed) for c in text):
        raise ValueError(f'{label} : caractère non autorisé (notamment =, $, *, guillemets ou symboles techniques).')
    balance = 0
    for c in text:
        balance += (c == '(') - (c == ')')
        if balance < 0:
            raise ValueError(f'{label} : parenthèses incorrectes.')
    if balance:
        raise ValueError(f'{label} : parenthèses incorrectes.')
    if not text[0].isalnum():
        raise ValueError(f'{label} : commencez par une lettre' + (' ou un chiffre.' if digits else '.'))
    return text


def validate_identity(client, project, product, prefix, *, optional_product=False):
    # Les imports historiques ne sont pas réécrits par les contrôles de formulaire.
    return (business_name(client, 'Client'), project_code(project, prefix),
            business_name(product, 'Produit', digits=True, optional=optional_product))


def text_rule(kind):
    """Expressions JavaScript Unicode pour les champs et les cellules éditables."""
    if kind in ('SU', 'PS'):
        return (rf'^{kind}[A-Za-z0-9_-]*[A-Za-z0-9]$',
                f'Code {kind} requis : lettres, chiffres, tirets ou underscores, avec un suffixe.')
    client = r"\p{L}[\p{L} ’'&.()/\-]*"
    product = r"(?=[\p{L}\p{Nd} ’'&.()/\-]*\p{L})[\p{L}\p{Nd}][\p{L}\p{Nd} ’'&.()/\-]*"
    if kind == 'client':
        return (rf'^{client}$', 'Client : lettres et ponctuation du nom uniquement, sans chiffres ni symboles techniques.')
    if kind == 'products':
        return (rf'^{product}( *, *{product})*$', 'Produits : noms contenant des lettres, séparés par une virgule ; pas de =, $, * ou guillemets.')
    if kind in ('product', 'name'):
        return (rf'^{product}$', 'Nom : au moins une lettre ; chiffres et ponctuation du nom admis, symboles techniques interdits.')
    raise ValueError(f'Type de champ inconnu : {kind}')


def validate_text(value, kind):
    if kind in ('SU', 'PS'):
        return project_code(value, kind)
    if kind == 'products':
        parts = str(value).split(',')
        return ', '.join(business_name(p, 'Produit', digits=True) for p in parts)
    return business_name(value, 'Client' if kind == 'client' else 'Nom', digits=kind != 'client')


def _accept_text(key, kind):
    """Seconde barrière serveur : une valeur refusée ne remplace pas la précédente."""
    value = st.session_state.get(key, '')
    value = filter_characters(value, kind)
    st.session_state[key] = value
    try:
        # Le vide permet d'effacer puis ressaisir ; le contrôle obligatoire reste métier.
        accepted = validate_text(value, kind) if str(value).strip() else ''
    except ValueError as exc:
        # Conserver le brouillon invalide visible, sans le transmettre au calcul.
        st.session_state[key+'_input_error'] = str(exc)
    else:
        st.session_state[key] = accepted
        st.session_state[key+'_accepted'] = accepted
        st.session_state.pop(key+'_input_error', None)


def live_text(container, label, *, kind, key, value='', **kwargs):
    """Validation native pendant la frappe (250 ms), sans JavaScript injecté."""
    current = st.session_state.get(key, value)
    # Les sélections préremplies ne passent pas forcément par on_change.
    if str(current).strip():
        try:
            st.session_state[key+'_accepted'] = validate_text(current, kind)
        except ValueError:
            pass  # Ne jamais réécrire silencieusement une identité importée.
    with container.container(key='filter_'+key):
        result = st.text_input(label, value=value, key=key,
            live=True, on_change=_accept_text, args=(key, kind), **kwargs)
        _input_filter(key=key+'_filter', data={'scope': 'st-key-filter_'+key, 'kind': kind})
    # Une validation navigateur seule cache les erreurs au serveur et laisse
    # les boutons actifs sur l'ancienne valeur : contrôler le brouillon ici.
    try:
        if str(result).strip():
            validate_text(result, kind)
        st.session_state.pop(key+'_input_error', None)
    except ValueError as exc:
        st.session_state[key+'_input_error'] = str(exc)
    error = st.session_state.get(key+'_input_error')
    if error:
        container.caption(f'Code {kind} incomplet.' if kind in ('SU', 'PS') else 'Saisie à compléter ou corriger.')
    return '' if error else result


def field_errors(fields):
    """Contrôles bloquants des valeurs affichées, indépendants des anciens aperçus."""
    errors = []
    for key, kind, required in fields:
        raw = st.session_state.get(key, '')
        try:
            if required or str(raw).strip():
                validate_text(raw, kind)
        except ValueError as exc:
            errors.append(str(exc))
    return errors


def identity_columns(prefix='SU', *, legacy=False):
    """Même validation côté navigateur pour les éditions directes des grilles."""
    names = ('end_customer', 'project_code', 'revenue_subcategory') if legacy else ('Client', 'Projet (code)', 'Produit')
    return {name: st.column_config.TextColumn(label, validate=text_rule(kind)[0],
                help=text_rule(kind)[1])
            for name, label, kind in zip(names, ('Client', 'Projet (code)', 'Produit'), ('client', prefix, 'product'))}


def multi(container, label, choices, key, **kwargs):
    choices = list(choices)
    if key in st.session_state:
        st.session_state[key] = [v for v in st.session_state[key] if v in choices]
    return container.multiselect(label, choices, key=key, **kwargs)


def single(container, label, choices, key, **kwargs):
    choices = list(choices)
    if key in st.session_state and st.session_state[key] not in choices:
        st.session_state.pop(key)
    return container.selectbox(label, choices, key=key, **kwargs)


def suggested_text(label, choices, key, initial='', *, kind='product'):
    options=['Nouveau…', *sorted(set(v for v in choices if v))]
    choice_key=key+'_choice'
    if key not in st.session_state: st.session_state[key]=initial
    def choose():
        selected=st.session_state[choice_key]
        st.session_state[key]='' if selected=='Nouveau…' else selected
        st.session_state.pop(key+'_accepted', None)
        st.session_state.pop(key+'_input_error', None)
    single(st, label+' existant', options, choice_key, on_change=choose)
    return live_text(st, label, key=key, kind=kind, value=initial)


def reset_scope(key, scope, *fields):
    if key in st.session_state and st.session_state[key] != scope:
        for field in fields:
            st.session_state[field]=''
            st.session_state.pop(field+'_choice',None)
            st.session_state.pop(field+'_accepted',None)
            st.session_state.pop(field+'_input_error',None)
    st.session_state[key]=scope
