import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * En-tête de page (charte) : titre 24/700 et description d'une ligne à gauche,
 * actions à droite (le bouton principal en dernier, un seul par écran).
 */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-6 flex flex-wrap items-end justify-between gap-4", className)}>
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-1.5 text-brand-text">{eyebrow}</div>}
        <h1 className="font-heading text-2xl font-bold tracking-tight text-ink">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Titre de section 16/600. */
export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn("font-heading text-base font-semibold text-ink", className)}>{children}</h2>;
}
