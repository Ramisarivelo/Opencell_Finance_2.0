# Règles métier opérationnelles

1. Les sources brutes sont en lecture seule.
2. Une ligne Forecast n’est prédite que si elle est explicitement impayée et future à la clôture.
3. Une identité événementielle ambiguë est conservée dans le rapport mais exclue de la prédiction.
4. Une prédiction est calculée une seule fois par événement canonique puis propagée aux scénarios invariants.
5. Les scénarios alternatifs ne sont jamais additionnés dans un agrégat cash consolidé.
6. Les factures ouvertes sont censurées à la clôture ; un paiement postérieur à cette date ne devient pas un événement observé.
7. Toute méthode publiée possède une version, une empreinte de données, une clôture et un statut de qualité.
