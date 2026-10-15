"""Tests dedies au Brier IPCW (``prediction.final_pipeline.ipcw_brier``).

Convention testee : ``p = P(T <= h)``, probabilite predite d'EVENEMENT avant
l'horizon (jamais une probabilite de survie). Un Brier score est une erreur :
plus bas = meilleur.

Style pytest (fonctions ``test_*`` + ``assert``), executable sans pytest :

    python -X utf8 tests\test_brier_metrics.py

 depuis la racine du projet :

    python -X utf8 analyses\tests\test_brier_metrics.py
"""
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from prediction.final_pipeline import BRIER_CONVENTION, ipcw_brier  # noqa: E402

H = 30.0


# ---------------------------------------------------------------------------
# Donnees synthetiques
# ---------------------------------------------------------------------------
def _no_censor_case(seed=0, n=400):
    """Durees sans censure + indicateur d'evenement observe avant H."""
    rng = np.random.default_rng(seed)
    dur = rng.exponential(60.0, n) + 1.0
    ev = np.ones(n, dtype=int)
    y = ((dur <= H) & (ev == 1)).astype(float)
    return dur, ev, y


def _censored_case(seed=1, n=400, cens_rate=0.3):
    """Meme schema avec une censure administrative avant/apres l'horizon."""
    rng = np.random.default_rng(seed)
    dur = rng.exponential(60.0, n) + 1.0
    ev = (rng.random(n) > cens_rate).astype(int)
    y = ((dur <= H) & (ev == 1)).astype(float)
    return dur, ev, y


# ---------------------------------------------------------------------------
# 1. Sens de la metrique : parfaite meilleure qu'inverse
# ---------------------------------------------------------------------------
def test_perfect_prediction_beats_inverse():
    dur, ev, y = _no_censor_case()
    perfect = ipcw_brier(dur, ev, y, H)
    inverse = ipcw_brier(dur, ev, 1.0 - y, H)
    assert perfect < inverse
    assert perfect < 0.5 < inverse


def test_perfect_prediction_near_zero():
    dur, ev, y = _no_censor_case()
    assert abs(ipcw_brier(dur, ev, y, H)) < 1e-9


def test_perfect_prediction_beats_inverse_with_censoring():
    dur, ev, y = _censored_case()
    perfect = ipcw_brier(dur, ev, y, H)
    inverse = ipcw_brier(dur, ev, 1.0 - y, H)
    assert perfect < inverse
    assert abs(perfect) < 1e-9


def test_constant_uninformative_reference():
    """Reference : une constante vaut environ p(1-p) ; l'ordre reste verifie."""
    dur, ev, y = _no_censor_case(n=2000)
    const = ipcw_brier(dur, ev, np.full(len(dur), 0.5), H)
    perfect = ipcw_brier(dur, ev, y, H)
    inverse = ipcw_brier(dur, ev, 1.0 - y, H)
    assert 0.2 < const < 0.3
    assert perfect < const < inverse


# ---------------------------------------------------------------------------
# 2. Monotonie avec l'erreur
# ---------------------------------------------------------------------------
def test_score_monotone_with_error():
    """Plus on d'eteriore la prédiction, plus le score monte."""
    dur, ev, y = _no_censor_case(n=600)
    n = len(dur)
    rng = np.random.default_rng(7)
    flip = rng.permutation(n)
    scores = []
    for k in (0, 50, 150, 300, 450):
        p = y.copy()
        p[flip[:k]] = 1.0 - p[flip[:k]]      # inversion progressive
        scores.append(ipcw_brier(dur, ev, p, H))
    assert all(np.isfinite(scores))
    assert scores == sorted(scores)
    assert scores[0] < scores[-1]


# ---------------------------------------------------------------------------
# 3. Censure avant l'horizon
# ---------------------------------------------------------------------------
def test_censored_before_horizon_carries_no_error_term():
    """Un sujet censure avant h ne doit pas peser dans le numerateur :
    changer sa prediction ne change pas le score (poids 0)."""
    dur, ev, y = _censored_case(cens_rate=0.4)
    before = ipcw_brier(dur, ev, y, H)
    perturbed = y.copy()
    cens_before_h = (dur < H) & (ev == 0)
    assert cens_before_h.any(), "le jeu synthetique doit contenir des censures avant h"
    perturbed[cens_before_h] = 1.0 - perturbed[cens_before_h]
    after = ipcw_brier(dur, ev, perturbed, H)
    assert abs(before - after) < 1e-12


def test_censored_still_counted_in_denominator():
    """Conformement a scikit-survival : les censures restent dans n."""
    dur, ev, y = _censored_case(cens_rate=0.4)
    n = len(dur)
    cases = (dur <= H) & (ev == 1)
    controls = dur > H
    assert cases.any() and controls.any()

    # estimation de G sur l'echantillon d'evaluation (defaut de la fonction)
    from lifelines import KaplanMeierFitter
    km = KaplanMeierFitter().fit(dur, event_observed=(1 - ev).astype(int))
    g_t = np.clip(km.survival_function_at_times(dur[cases]).to_numpy(dtype=float).ravel(),
                  0.01, 1.0)
    g_h = float(np.clip(km.survival_function_at_times([H]).to_numpy(dtype=float).ravel()[0],
                        0.01, 1.0))
    num = float(((1.0 - y[cases]) ** 2 / g_t).sum()
                + (y[controls] ** 2 / g_h).sum())
    expected = num / n                      # n = toutes les observations, censures comprises
    got = ipcw_brier(dur, ev, y, H)
    assert abs(got - expected) < 1e-12


# ---------------------------------------------------------------------------
# 4. Horizon non observable
# ---------------------------------------------------------------------------
def test_horizon_beyond_observed_follow_up_is_nan():
    dur, ev, y = _no_censor_case(n=200)
    assert np.isnan(ipcw_brier(dur, ev, y, float(dur.max()) + 10.0))
    assert np.isnan(ipcw_brier(dur, ev, y, float(dur.max())))


def test_invalid_horizon_is_nan():
    dur, ev, y = _no_censor_case(n=100)
    assert np.isnan(ipcw_brier(dur, ev, y, 0.0))
    assert np.isnan(ipcw_brier(dur, ev, y, -30.0))
    assert np.isnan(ipcw_brier(dur, ev, y, float("nan")))


def test_all_censored_before_horizon_is_nan():
    dur = np.array([5.0, 8.0, 12.0])
    ev = np.zeros(3, dtype=int)             # tout censure avant h = 30
    assert np.isnan(ipcw_brier(dur, ev, np.array([0.1, 0.2, 0.3]), H))


def test_empty_input_is_nan():
    assert np.isnan(ipcw_brier(np.array([]), np.array([]), np.array([]), H))


# ---------------------------------------------------------------------------
# 5. Convention documentee
# ---------------------------------------------------------------------------
def test_convention_is_explicit():
    assert BRIER_CONVENTION == "event_probability"


def test_event_probability_direction():
    """p eleve pour un evenement observe -> erreur faible (convention evenement)."""
    dur, ev, y = _no_censor_case()
    lo = ipcw_brier(dur, ev, 0.1 * np.ones(len(dur)), H)   # pret a "non-evenement"
    hi = ipcw_brier(dur, ev, y.copy(), H)
    assert hi < lo


# ---------------------------------------------------------------------------
# 6. Comparaison scikit-survival (brier_score / integrated_brier_score)
# ---------------------------------------------------------------------------
def _sksurv_available():
    try:
        import sksurv.metrics  # noqa: F401
        return True
    except Exception:
        return False


def _as_structured(dur, ev):
    return np.array([(bool(a), float(b)) for a, b in zip(ev, dur)],
                    dtype=[("event", "?"), ("time", "<f8")])


def test_matches_sksurv_brier_score():
    if not _sksurv_available():
        print("      [SKIP] scikit-survival absent")
        return
    from sksurv.metrics import brier_score
    dur, ev, y = _censored_case(seed=3, n=500, cens_rate=0.25)
    rng = np.random.default_rng(11)
    p = np.clip(y * 0.75 + rng.random(500) * 0.25, 0.0, 1.0)   # predictions imparfaites
    ytest = _as_structured(dur, ev)
    # meme echantillon pour train et test -> meme estimation de G des deux cotes
    _, ref = brier_score(ytest, ytest, (1.0 - p).reshape(-1, 1), [H])
    ours = ipcw_brier(dur, ev, p, H)
    assert abs(ours - float(ref[0])) < 5e-3, (ours, float(ref[0]))


def test_matches_sksurv_integrated_brier_score():
    if not _sksurv_available():
        print("      [SKIP] scikit-survival absent")
        return
    from sksurv.metrics import integrated_brier_score
    dur, ev, _ = _censored_case(seed=5, n=500, cens_rate=0.25)
    rng = np.random.default_rng(13)
    times = [30.0, 60.0, 90.0]
    # proba d'evenement croissante avec l'horizon -> survie decroissante (exigence sksurv)
    base = rng.random(500)
    est_event = np.column_stack([np.clip(base * f, 0.0, 1.0) for f in (0.4, 0.7, 0.95)])
    est_surv = 1.0 - est_event
    ytest = _as_structured(dur, ev)
    ref = float(integrated_brier_score(ytest, ytest, est_surv, times))
    ours = [ipcw_brier(dur, ev, est_event[:, i], t) for i, t in enumerate(times)]
    ours_ibs = float(np.trapezoid(ours, times) / (times[-1] - times[0]))
    assert abs(ours_ibs - ref) < 1e-2, (ours_ibs, ref)


def test_sksurv_agrees_on_perfect_vs_inverse():
    if not _sksurv_available():
        print("      [SKIP] scikit-survival absent")
        return
    from sksurv.metrics import brier_score
    dur, ev, y = _censored_case(seed=9, n=500, cens_rate=0.2)
    ytest = _as_structured(dur, ev)
    _, ref_perfect = brier_score(ytest, ytest, (1.0 - y).reshape(-1, 1), [H])
    _, ref_inverse = brier_score(ytest, ytest, y.reshape(-1, 1), [H])
    ours_perfect = ipcw_brier(dur, ev, y, H)
    ours_inverse = ipcw_brier(dur, ev, 1.0 - y, H)
    assert ours_perfect < ours_inverse
    assert float(ref_perfect[0]) < float(ref_inverse[0])
    assert abs(ours_perfect - float(ref_perfect[0])) < 1e-3
    assert abs(ours_inverse - float(ref_inverse[0])) < 1e-3


# ---------------------------------------------------------------------------
# Execution autonome (sans pytest)
# ---------------------------------------------------------------------------
def _run_all() -> int:
    tests = [
        (name, fn)
        for name, fn in sorted(globals().items())
        if name.startswith("test_") and callable(fn)
    ]
    passed, failed = 0, []
    for name, fn in tests:
        try:
            fn()
            passed += 1
            print(f"[PASS] {name}")
        except AssertionError as exc:
            failed.append((name, repr(exc)))
            print(f"[FAIL] {name} : {exc}")
        except Exception as exc:  # pragma: no cover
            failed.append((name, repr(exc)))
            print(f"[ERROR] {name} : {type(exc).__name__}: {exc}")
    print(f"\n{passed} passed, {len(failed)} failed / {len(tests)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(_run_all())
