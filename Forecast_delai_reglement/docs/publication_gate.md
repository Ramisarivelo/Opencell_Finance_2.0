# Publication T10–T16

Statut d'implémentation : IMPLEMENTED / EXECUTION_REQUIRED.

La sélection finale doit être gelée sur validation/calibration avant lecture du
test 2026. La publication production exige pytest vert, bundle chargeable,
export Excel vérifié et trois clôtures prospectives.

## État au 2026-10-26

Trois clôtures de fin de mois ont été rejouées sur le snapshot Power BI :
`2026-07-31`, `2026-08-31` et `2026-09-30`. Chacune porte sur 37 610 événements
Forecast, avec 0 paiement Forecast observé. Les trois jeux de prédictions sont
identiques (une seule empreinte), car la première facture Forecast est datée du
`2026-10-01` et `Date paid` s'arrête au `2026-09-18`. Aucune clôture n'a atteint
les 120 jours de maturité requis. Ce sont des replays rétrospectifs, pas trois
clôtures prospectives indépendantes.

La porte reste **BLOCKED** :

1. T11-T12 rétrospectifs uniquement, sans validation hors échantillon.
2. T15 : 3 replays identiques, 0 clôture prospective, 0 paiement observé.
3. Adaptateur ML Cox/RSF non validé en production.
4. Validation humaine et arrêté métier non signés.

Décision : mode **OMBRE**, baseline `Baseline_Mediane_Client`, aucune
publication. Les preuves sont dans `data/t15/report.json` et
`data/t16/publication_gate.json`.
