/**
 * Registre unique des modules : navigation, fil d'Ariane et pages « Bientôt ».
 * Les icônes sont des noms Lucide résolus dans la barre latérale.
 */
export type ModuleStatus = "live" | "soon";

export type ModuleEntry = {
  key: string;
  href: string;
  title: string;
  /** Une ligne, affichée sous le titre de la page. */
  summary: string;
  icon: "chart-line" | "receipt-text" | "calendar-check" | "clock-alert" | "sparkles" | "database";
  status: ModuleStatus;
};

export type ModuleSection = { label: string; modules: ModuleEntry[] };

export const SECTIONS: ModuleSection[] = [
  {
    label: "Facturation",
    modules: [
      {
        key: "mrr",
        href: "/mrr",
        title: "Créer / gérer mon MRR",
        summary: "Pilotez le MRR par scénario : KPI, pont mensuel et mouvements.",
        icon: "chart-line",
        status: "live",
      },
      {
        key: "billing",
        href: "/facturation",
        title: "Base de facturation",
        summary: "Chargez un MRR, contrôlez-le, puis générez la facturation prévisionnelle.",
        icon: "receipt-text",
        status: "live",
      },
    ],
  },
  {
    label: "Clôture",
    modules: [
      {
        key: "cutoff",
        href: "/cut-off",
        title: "Écritures de cut-off",
        summary: "Contrôlez PCA, FAE et AAE, puis générez les écritures du mois de clôture dans Pennylane.",
        icon: "calendar-check",
        status: "live",
      },
    ],
  },
  {
    label: "Recouvrement",
    modules: [
      {
        key: "overdue",
        href: "/retards",
        title: "Factures en retard",
        summary: "Suivez les impayés Pennylane et validez les dates de règlement attendues.",
        icon: "clock-alert",
        status: "live",
      },
      {
        key: "prediction",
        href: "/prediction",
        title: "Prédiction du délai de règlement",
        summary: "Estimation statistique des dates de paiement.",
        icon: "sparkles",
        status: "soon",
      },
    ],
  },
  {
    label: "Données",
    modules: [
      {
        key: "data",
        href: "/donnees",
        title: "Sources de données",
        summary: "Factures Fact_Revenue, connexions Power BI et Pennylane.",
        icon: "database",
        status: "live",
      },
    ],
  },
];

export const MODULES = SECTIONS.flatMap((section) =>
  section.modules.map((module) => ({ ...module, section: section.label })),
);

export const HOME_HREF = "/facturation";

export function moduleForPath(pathname: string) {
  return MODULES.find((module) => pathname === module.href || pathname.startsWith(`${module.href}/`));
}
