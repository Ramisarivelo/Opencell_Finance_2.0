import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Carte KPI (charte) : libellé 13 px, valeur 28 px en IBM Plex Mono, une ligne
 * de contexte. Carte en verre, plate. Cliquable si `onClick` / `href` fourni
 * par un parent (passer `interactive`).
 */
export function KpiCard({
  label,
  value,
  context,
  tone = "neutral",
  interactive = false,
  className,
  ...props
}: {
  label: ReactNode;
  value: ReactNode;
  context?: ReactNode;
  tone?: "neutral" | "positive" | "negative" | "brand";
  interactive?: boolean;
  className?: string;
} & Omit<React.ComponentProps<"div">, "children">) {
  return (
    <div
      className={cn(
        "glass flex min-w-0 flex-col gap-1.5 p-[18px]",
        interactive &&
          "cursor-pointer transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-[0_0_0_1px_var(--brand),var(--glass-shadow)] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
      {...props}
    >
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span
        className={cn(
          "figure truncate text-[28px] leading-none font-medium tracking-tight text-ink",
          tone === "positive" && "text-success",
          tone === "negative" && "text-destructive",
          tone === "brand" && "text-brand-text",
        )}
      >
        {value}
      </span>
      {context && <span className="truncate text-xs text-muted-foreground">{context}</span>}
    </div>
  );
}
