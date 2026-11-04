"use client";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Étape repliable. Le contenu n'est monté qu'à l'ouverture : les contrôles Pennylane des
 * panneaux de publication ne partent donc que lorsque l'utilisateur les demande.
 */
export function Disclosure({
  title,
  hint,
  badge,
  defaultOpen = false,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ChevronRight
          className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
          strokeWidth={1.8}
        />
        <span className="text-sm font-semibold text-ink">{title}</span>
        {hint && <span className="hidden truncate text-sm text-muted-foreground md:inline">{hint}</span>}
        {badge && <span className="ml-auto shrink-0">{badge}</span>}
      </button>
      {open && <div className="px-4 pb-4">{children}</div>}
    </div>
  );
}
