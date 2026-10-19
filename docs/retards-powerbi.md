# Factures en retard : dates de paiement attendues dans Power BI

L’application n’écrit plus dans SharePoint et ne pilote plus l’actualisation du jeu de données. Quand un utilisateur **valide** des dates de paiement attendues dans /retards, elles sont écrites immédiatement dans une table PostgreSQL (Neon) que Power BI lit comme source de données. Power BI ne pouvant pas être modifié directement, cette table est le point d’intégration.

## La table `overdue_payment_date`

Une ligne par **ligne de facture** (même granularité que `Fact_Revenue`). Chaque validation d’une facture remplace toutes ses lignes, dans la même transaction que le journal d’audit. Une facture sans ligne détaillée dans Pennylane produit une seule ligne avec `invoice_line_id = ''`.

| Colonne | Type | Signification |
| --- | --- | --- |
| `company_id` | texte | Société Pennylane. |
| `pennylane_invoice_id` | texte | Identifiant technique Pennylane de la facture. |
| `invoice_line_id` | texte | Identifiant de ligne Pennylane. **Clé de fusion avec « Invoice Line ID »**. Vide si la facture n’a pas de ligne détaillée. |
| `invoice_id` | texte | Numéro de facture affiché. **Clé de fusion avec « Invoice ID »**. |
| `customer` | texte | Client facturé (« Billable customer »). |
| `due_date` | date | Échéance de la facture. |
| `currency` | texte | Devise. |
| `amount_incl_vat` | décimal | Montant TTC de la ligne. |
| `base_amount_ex_vat` | décimal | Montant HT de la ligne (TTC − TVA). Égal au TTC si la facture n’a pas de ligne détaillée. |
| `invoice_remaining` | décimal | Solde restant dû de la **facture entière** (non réparti par ligne). Tenu à jour à chaque synchronisation. |
| `expected_payment_date` | date | **« Date payment expected »** : date de paiement attendue validée. |
| `revision` | entier | Nombre de validations de la facture (1 à la première, +1 à chaque modification de date). |
| `validated_by` | texte | Adresse e-mail Entra de l’utilisateur ayant validé. |
| `validated_at` | horodatage (UTC) | Instant de la dernière validation. |
| `status` | texte | `validated` : facture encore en retard. `closed` : facture soldée ou retirée de Pennylane ; la date reste consultable. |
| `closed_at` | horodatage (UTC) | Instant où la facture est sortie des retards (`status = closed`). |

Clé primaire : `(company_id, pennylane_invoice_id, invoice_line_id)`.

L’historique complet (date précédente, origine manuelle ou règle, acteur, instant) reste dans `overdue_date_change`, en ajout seul, et la date retenue avec sa révision dans `overdue_correction`.

## Brancher Power BI

1. Dans Power BI Desktop : **Obtenir les données → Base de données PostgreSQL**. Serveur et base : ceux de la chaîne de connexion Neon (hôte `…neon.tech`, port 5432, SSL requis). Identifiants : le rôle Neon **en lecture seule** dédié à Power BI (`powerbi_reader`, voir `docs/facturation-powerbi.md`), qui n’a de droits que sur des **vues** : `GRANT SELECT ON overdue_payment_date_powerbi TO powerbi_reader`. Ne pas réutiliser le rôle de l’application ni lui donner de droits sur les tables brutes : le rôle n’a aucun droit sur `overdue_payment_date` ni sur `overdue_correction`.
2. Choisir la vue `overdue_payment_date_powerbi` (mêmes colonnes que la table `overdue_payment_date`), mode Importation. Pour la seule date retenue par facture : vue `overdue_correction_powerbi` (`company_id`, `invoice_id`, `expected_date`, `revision`, `updated_at`). Filtrer `status = 'validated'` si seules les factures encore dues doivent recevoir une date.
3. Dans Power Query, fusionner la table avec `Fact_Revenue` :
   - **Invoice ID** = `invoice_id`
   - **Invoice Line ID** = `invoice_line_id`
   - Type de jointure : externe gauche (toutes les lignes de `Fact_Revenue`).
4. Développer la colonne fusionnée et renommer `expected_payment_date` en **Date payment expected**.
5. Actualisation : planifier l’actualisation du jeu de données dans le service Power BI (passerelle si nécessaire). L’application ne la déclenche pas : une date validée est lisible dans Neon dès la validation, visible dans Power BI à la prochaine actualisation.

Rappel : les factures sans ligne détaillée n’ont pas de correspondance sur « Invoice Line ID » ; pour elles, fusionner sur « Invoice ID » seul avec `invoice_line_id = ''`.

## Synchronisation avec Pennylane

Le module lit `GET /customer_invoices` (lecture seule). La première ouverture lit toutes les factures échues et impayées ; ensuite, « Actualiser » (et un rafraîchissement automatique à l’ouverture de la page si la dernière synchronisation a plus de 3 minutes) ne lit que ce qui a changé depuis le filigrane enregistré dans `overdue_sync_state` : factures modifiées, factures devenues échues avec le temps, factures supprimées. Une facture soldée ou annulée disparaît de la liste et ses lignes passent à `status = closed`. « Resynchroniser tout » relit l’ensemble de Pennylane.
