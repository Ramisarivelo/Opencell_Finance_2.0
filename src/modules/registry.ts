/**
 * Registre unique des modules : navigation, fil d'Ariane et pages « Bientôt ».
 * Les icônes sont des noms Lucide résolus dans la barre latérale. Les textes (titres, résumés,
 * sections) sont dans `src/i18n/messages/<langue>/shell.json` : `nav.sections.<id>` et
 * `nav.modules.<key>.{title,summary}`.
 */
export type ModuleStatus = "live" | "soon";

export type ModuleEntry = {
  key: string;
  href: string;
  icon: "chart-line" | "receipt-text" | "calendar-check" | "clock-alert" | "sparkles" | "database";
  status: ModuleStatus;
};

export type ModuleSection = { id: string; modules: ModuleEntry[] };

export const SECTIONS: ModuleSection[] = [
  {
    id: "billing",
    modules: [
      { key: "mrr", href: "/mrr", icon: "chart-line", status: "live" },
      { key: "billing", href: "/facturation", icon: "receipt-text", status: "live" },
    ],
  },
  {
    id: "closing",
    modules: [{ key: "cutoff", href: "/cut-off", icon: "calendar-check", status: "live" }],
  },
  {
    id: "collection",
    modules: [
      { key: "overdue", href: "/retards", icon: "clock-alert", status: "live" },
      { key: "prediction", href: "/prediction", icon: "sparkles", status: "soon" },
    ],
  },
  {
    id: "data",
    modules: [{ key: "data", href: "/donnees", icon: "database", status: "live" }],
  },
];

export const MODULES = SECTIONS.flatMap((section) =>
  section.modules.map((module) => ({ ...module, section: section.id })),
);

export const HOME_HREF = "/facturation";

export function moduleForPath(pathname: string) {
  return MODULES.find((module) => pathname === module.href || pathname.startsWith(`${module.href}/`));
}
