# Protocole T15 — trois clôtures prospectives réelles

## Objet

T15 valide le comportement du pilote sur **trois clôtures réellement exécutées à l’avance**. Une clôture rejouée après la collecte des paiements est une rétrospective et ne peut pas valider T15.

Le protocole ne publie aucune écriture et n’écrit jamais `Date paid`. Il produit uniquement des registres, des contrôles et un rapprochement en lecture seule.

## Unité de suivi

L’unité est l’`event_id` d’une facture Forecast. Un événement peut avoir plusieurs scénarios (`Board Forecast`, `Sales Funnels`, etc.) :

- une seule date `Date payment expected` est calculée par événement ;
- cette date est recopiée à l’identique pour tous ses scénarios ;
- les lignes sont conservées avec `scenario` pour permettre le contrôle de cohérence.

Les factures réelles, les lignes déjà payées et les factures en retard ne sont pas des événements prospectifs Forecast. Elles servent uniquement au référentiel historique et au rapprochement lorsqu’un paiement est observé.

## Séquence obligatoire pour chaque clôture

1. **Fixer la date d’arrêté** au dernier jour calendaire du mois (`YYYY-MM-DD`).
2. **Geler l’extraction** Power BI avant toute observation postérieure. Conserver le nom du fichier, son empreinte SHA-256, la date/heure UTC et le nombre de lignes.
3. **Construire la population** : `Source=Forecast`, `Payment status=Unpaid`, facture future par rapport à l’arrêté, identifiant non vide.
4. **Générer les prédictions** avec la version de code et la configuration identifiées. Ne jamais utiliser une information postérieure à l’arrêté.
5. **Archiver le registre immuable** : une ligne par scénario, `event_id`, arrêté, date prédite, méthode, statut et version.
6. **Attendre l’observation** dans une extraction ultérieure. Le rapprochement doit être réalisé sur un identifiant stable ; à défaut, il reste en revue et ne doit pas être rapproché par montant seul.
7. **Calculer les métriques** uniquement pour les paiements observés et qualifiés. Les lignes non payées restent censurées, sans imputation.
8. **Clôturer le contrôle** avec un rapport signé techniquement puis une validation humaine métier.

## Registre minimal obligatoire

Le fichier d’entrée de chaque clôture doit contenir au minimum :

`event_id`, `scenario`, `client_id`, `invoice_id`, `invoice_date`, `prediction_cutoff_date`, `predicted_payment_date`, `prediction_method`, `prediction_status`, `source_snapshot`, `source_sha256`, `prediction_code_version`.

Le fichier de suivi postérieur ajoute :

`observation_snapshot`, `observation_sha256`, `observed_paid_date`, `observed_payment_status`, `match_status`, `match_method`, `review_reason`.

`observed_paid_date` est vide tant que le paiement réel n’est pas présent dans une extraction ultérieure. Il ne doit jamais être fabriqué à partir de la date prédite.

## Contrôles bloquants

Pour chaque clôture :

- arrêté égal au dernier jour du mois ;
- snapshot et code version renseignés ;
- aucun `event_id` vide ou dupliqué pour un même scénario ;
- aucun scénario Forecast hors périmètre ;
- aucune date prédite antérieure à l’arrêté ou à la date de facture ;
- même date prédite pour tous les scénarios d’un même événement ;
- aucune donnée postérieure à l’arrêté utilisée pour produire la prédiction ;
- aucune écriture comptable ou publication déclenchée.

Pour les trois clôtures :

- trois arrêtés distincts et consécutifs ;
- prédictions gelées avant l’observation des paiements ;
- extraction d’évaluation postérieure disponible pour chaque arrêté ;
- rapprochement par identifiant stable ;
- délai d’observation minimal de 120 jours, ou règle métier approuvée documentée ;
- métriques calculées sur une population observée suffisante, avec le nombre de censures indiqué.

## Décision T15

T15 est `VALIDÉ` uniquement si les trois clôtures passent les contrôles et si le procès-verbal métier confirme le périmètre, les exclusions, le seuil de revue et la méthode retenue. Sinon, le statut est `BLOQUÉ` ou `EN_ATTENTE`, sans publication.

## Critères de déblocage actuels

Les trois replays déjà produits ne satisfont pas ce protocole : ils utilisent le même snapshot et ne contiennent aucun paiement Forecast observé après la prédiction. Ils restent donc informatifs et ne comptent pas comme clôtures prospectives.
