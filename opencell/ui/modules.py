"""Registre des modules de l'application : source unique de la navigation.

Ajouter un module :
1. déclarer un ``Module`` dans ``MODULES`` (section, titre, icône Material, URL) ;
2. créer ``opencell/ui/pages/<key>.py``, qui appelle le rendu du module ;
3. passer ``status`` à ``"live"`` quand le module est livré (``"soon"`` affiche la
   pastille « Bientôt » dans la barre latérale et la page d'attente générique).

Les pages partagent la session : MRR chargé, mois de clôture, référentiel et
résultats de la base de facturation restent disponibles d'un module à l'autre.
"""
from dataclasses import dataclass, field

SECTIONS = ("Facturation", "Clôture", "Recouvrement")


@dataclass(frozen=True)
class Module:
    key: str
    section: str
    title: str
    icon: str
    url: str
    status: str                 # "live" ou "soon"
    summary: str
    features: tuple = field(default_factory=tuple)
    depends_on: str | None = None   # module dont les résultats alimentent celui-ci

    @property
    def page_path(self) -> str:
        """Chemin du script de page, relatif au point d'entrée ``app.py``."""
        return f"opencell/ui/pages/{self.key}.py"

    @property
    def live(self) -> bool:
        return self.status == "live"


MODULES = (
    Module("mrr_manager", "Facturation", "Créer / gérer mon MRR", ":material/edit_note:", "mrr", "live",
           "Créer, importer et contrôler les deux scénarios MRR Input 3.0 avant la base de facturation."),
    Module("billing", "Facturation", "Base de facturation", ":material/receipt_long:", "facturation", "live",
           "Chargez un MRR, contrôlez-le, puis exportez les scénarios BC, SF et WC au format du modèle Revenue."),
    Module("cut_off", "Clôture", "Écritures de cut-off", ":material/event_available:", "cut-off", "live",
           "Préparer les écritures de fin de période à partir de la base de facturation et du mois de clôture.",
           ("FAE (factures à établir, accruals) : chiffre d’affaires acquis sur la période mais pas encore facturé.",
            "PCA (produits constatés d’avance) : part des factures émises qui couvre des périodes postérieures à la clôture.",
            "Même mois de clôture et mêmes scénarios que la base de facturation."),
           depends_on="billing"),
    Module("overdue", "Recouvrement", "Factures en retard", ":material/assignment_late:", "retards", "live",
           "Suivre les factures échues et non réglées.",
           ("Factures échues non payées, par client.",
            "Ancienneté des retards par tranche (Aging bucket) et jours de dépassement (Days past due).")),
    Module("payment_prediction", "Recouvrement", "Prédiction du délai de règlement", ":material/insights:", "prediction",
           "soon", "Estimer la date de règlement des factures prévisionnelles.",
           ("Ce module accueillera les travaux d’analyse des délais de règlement du dossier analyses/.",
            "En attendant, la base de facturation renseigne déjà la date de paiement prévue.",
            "Elle utilise le délai du référentiel, puis le délai moyen historique (Power BI ou fichier importé).")),
)
BY_KEY = {module.key: module for module in MODULES}
HOME = BY_KEY["billing"]
