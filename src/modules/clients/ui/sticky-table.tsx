import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * En-tête collant : le composant `Table` enveloppe le tableau dans son propre conteneur défilant, ce qui
 * empêche l'en-tête de se coller au conteneur de la page. Ici, un seul conteneur défile dans les deux sens
 * et le liseré bas de l'en-tête est une ombre interne (une bordure de cellule ne suit pas le défilement).
 */
export const STICKY_HEAD = "sticky top-0 z-10 bg-popover shadow-[inset_0_-1px_0_var(--input)]";

export function StickyTable({
  caption,
  tableClassName,
  className,
  children,
}: {
  /** Légende pour les lecteurs d'écran. */
  caption: string;
  /** Largeur minimale du tableau (défilement horizontal en dessous). */
  tableClassName?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("max-h-[70vh] overflow-auto rounded-md border", className)}>
      <table className={cn("w-full caption-bottom text-sm", tableClassName)}>
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}
