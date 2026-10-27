# Suivi prospectif

Le registre `data/outputs/prediction_register.csv` conserve l’événement, la clôture, la date prédite, la méthode et la version. À chaque nouvelle clôture, le suivi compare les paiements observés aux prédictions, mesure la couverture des intervalles, le WAPE cash et le biais, puis signale les écarts par client, catégorie et horizon. Trois clôtures observées sont nécessaires avant toute décision opérationnelle.

Au 2026-10-26, les trois clôtures de fin de mois (`2026-07-31`, `2026-08-31`,
`2026-09-30`) ont été rejouées dans `data/t15/three_closures`. Elles ne sont pas
prospectives : les 37 610 factures Forecast sont toutes datées à partir du
`2026-10-01` et aucune n'a de `Date paid`. Les trois jeux de prédictions sont
identiques. Le suivi reste donc sans observation et la porte demeure fermée.
