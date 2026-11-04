import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Tableau à en-tête collant, sur le socle de la charte (`data-table`, voir globals.css) : posé sur le verre,
 * sans fond ni bordure propres. Un seul conteneur défile, verticalement ; `[data-scroll]` colle l'en-tête.
 * Aucun défilement horizontal : les colonnes secondaires se regroupent ou se replient.
 */
export function StickyTable({
  caption,
  tableClassName,
  className,
  children,
}: {
  /** Légende pour les lecteurs d'écran. */
  caption: string;
  tableClassName?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div data-scroll="" className={cn("max-h-[70vh] overflow-y-auto overflow-x-clip", className)}>
      <table className={cn("data-table caption-bottom", tableClassName)}>
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}
