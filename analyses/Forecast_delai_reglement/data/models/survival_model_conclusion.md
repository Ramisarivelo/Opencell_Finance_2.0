# Conclusion — notebook 04 (survival model)

- **Jeu de données** : 2338 factures éligibles (2015-2026), 2241 payées avant la coupure native (2026-08-31), 97 censurées (4,1 %).
- **Périmètre** : prédiction du délai de règlement au moment de l'émission, validation temporelle walk-forward (8 plis 2019→2026, 2177 lignes poolées dont 2080 paiements).
- **Méthode retenue** : `baseline_customer_median` (médiane client, MAE poolé **22,0 j**). Aucun modèle de survie n'atteint le seuil conservateur de gain ≥ 2 % : le meilleur (RSF) est à −1,8 % (MAE 21,6 j), sans significativité (p=0,17).
- **Chiffres réconciliés** : les valeurs annoncées dans les versions antérieures du rapport (MAE 18,0 j) provenaient d'un sous-échantillon partiel ; les références auditées `data/outputs/audit_final/*` et le notebook 04 donnent **MAE poolé 22,0 j** (médiane client) et **21,6-21,8 j** (RSF), segments dégradés pour les nouveaux clients (38,4 j).
- **Bonnes performances en classement / distribution** : RSF maison C-index poolé 0,611, couverture Q25-Q75 57,7 % (50 % nominal), calibration ±5 pts jusqu'à 60 j.
- **Fuite de données** : contrôlée (aucune variable future ; historique client strictement point-in-time, calculé par pli).

## Sections 15-19 (annexe : implémentations indépendantes et extensions)

Le notebook 04 contient désormais 52 cellules (sections 15-19) avec scikit-survival 0.28.0
(RSF indépendant + Gradient Boosting), l'audit de risques proportionnels formel, et l'analyse
des nouveaux clients. Sorties dans `data/outputs/survival_experiments/`.

| Modèle (8 plis poolés, 2177 lignes) | MAE | C-index | Verdict |
|---|---|---|---|
| Baseline_Mediane_Client | 22,0 | — | référence |
| Q50_RSF maison (cfg_01, 80 arbres) | **21,9** | **0,607** | ≈ baseline |
| Q50_SKSURV_RSF_a (meilleur sksurv) | **21,8** | 0,559 | ≈ baseline |
| Q50_SKSURV_RSF_b / _c | 21,8 / 21,9 | 0,526 / 0,554 | ≈ baseline |
| Q50_GB_a (meilleur Gradient Boosting) | 22,4 | 0,618 | > baseline |
| Q50_Cox | 30,9 | 0,570 | pire en ponctuel |

- **scikit-survival 0.28.0** confirme le RSF maison : mêmes ordres de grandeur (gain −1,0 % max vs 22,0),
  aucun dépassement du seuil de 2 %. La forêt maison est visée (C-index 0,607 vs 0,526-0,559 sksurv) ;
  ses hyperparamètres ont été accordés par un tuning 8 configs (cellule 34).
- **Gradient Boosting Survival** : reste au-dessus de la médiane client (22,4 j) malgré le meilleur
  C-index (0,618) — utile en classement, pas en ponctuel.
- **Audit PH (Cox)** : 23 variables / 114 violent l'hypothèse de risques proportionnels (Pente β·log(t)
  significative, p<0,05 ; ex. `Revenue_Subcategory_Support expertise`). Retirer la variable la plus
  violante ou transformer log(Amount) ne change rien (MAE 30,9) ; stratifier dégrade (32,4 j) et échoue
  sur 2 plis. → le Cox reste un modèle de distribution, non un modèle ponctuel de production.
- **Nouveaux clients** : 7 % des factures (145) sans paiement d'historique ; taux de repli vers le
  quantile de segment 100 % sur ce groupe. MAE par niveau `Prediction_Reliability` :
  Très faible (0) 38,4 j · Faible (1-2) 28,9-31,9 j · Moyenne (3-9) 24,8 j · Élevée (10+) 19,6 j.
  Les clients sans historique sont naturellement mal prédits (le fallback segment n'améliore pas la
  médiane globale pour le groupe « 0 paiement ») — à afficher explicitement dans l'outil.
- **Décision de production inchangée** : point = médiane client, distribution/classement = RSF.
  La section 19 du notebook documente cette décision (seuil 2 %, gain maximum constaté < 2 %).

## Limites et prochaines étapes

- **Limites** : jeu réduit (2338 factures) ; variabilité temporelle forte des premiers plis
  (pli 2020 : 53,9 j) ; Brier aux horizons courts impropre à départager ; pas de facture émise après
  août 2026 pour mesurer la fenêtre « sept. 2026 → 2027 ».
- **Prochaines étapes** : consommation du bundle par `05_backtesting.ipynb` et `app.py`,
  réévaluation périodique (rajeunissement de la coupure), suivi de la couverture en production.