# Première clôture prospective

Le dossier `2026-10-31` contient le plan de préparation. Aucun registre n'est créé avant la date réelle de l'arrêté.

Le 31/10/2026 ou après, avec l'extraction Power BI gelée du jour :

```powershell
python scripts/prepare_first_prospective_closure.py --cutoff 2026-10-31 --execute
python scripts/validate_t15_prospective_closures.py --directory data/t15/prospective_closures
```

Le script copie l'extraction, calcule son SHA-256, sélectionne Forecast/Unpaid futur et génère un registre expérimental. Il n'écrit jamais `Date paid` et ne publie aucune écriture.
