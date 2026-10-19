import { cn } from "@/lib/utils";

/**
 * Tuile d'application (charte BIOS) : dégradé doux bicolore de la couleur de
 * l'app, pictogramme blanc, ombre teintée. Opencell garde son rouge historique,
 * réservé à cette tuile.
 */
export function AppTile({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-9 shrink-0 place-items-center rounded-xl bg-linear-to-br from-[#e2364a] to-[#a90f20] shadow-[0_6px_14px_-6px_rgb(207_20_40/0.7)]",
        className,
      )}
    >
      <svg viewBox="0 0 21 21.05" className="size-[18px]" role="img" aria-label="Opencell">
        <path
          fill="#fff"
          d="M166.309,277.588a10.633,10.633,0,0,0,20.385,0h-4.98a5.656,5.656,0,0,1-10.4,0Zm20.564-5.093a10.623,10.623,0,0,0-20.752,0h4.9a5.694,5.694,0,0,1,10.972,0Z"
          transform="translate(-166.12 -264.144)"
        />
      </svg>
    </span>
  );
}
