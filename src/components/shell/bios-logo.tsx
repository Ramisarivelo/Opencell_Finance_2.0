import { cn } from "@/lib/utils";

/**
 * Logo BIOS Expertise, redessiné en vectoriel : fond bleu nuit, « BI » orange (couleur de marque BIOS),
 * « OS » blanc, et « EXPERTISE » en capitales espacées sous BIOS.
 * `compact` : version carrée « BIOS » seule pour la barre latérale repliée.
 */
const NAVY = "#1b2b4b";
const ORANGE = "#e8702a";

export function BiosLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  if (compact) {
    return (
      <svg
        viewBox="0 0 44 44"
        role="img"
        aria-label="BIOS Expertise"
        className={cn("size-10 shrink-0", className)}
      >
        <rect width="44" height="44" rx="9" fill={NAVY} />
        <text
          x="22"
          y="27"
          textAnchor="middle"
          fontFamily="var(--font-schibsted), system-ui, sans-serif"
          fontWeight="800"
          fontSize="17"
          letterSpacing="-0.5"
        >
          <tspan fill={ORANGE}>BI</tspan>
          <tspan fill="#ffffff">OS</tspan>
        </text>
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 132 56"
      role="img"
      aria-label="BIOS Expertise"
      className={cn("h-12 w-auto shrink-0", className)}
    >
      <rect width="132" height="56" rx="10" fill={NAVY} />
      <text
        x="66"
        y="34"
        textAnchor="middle"
        fontFamily="var(--font-schibsted), system-ui, sans-serif"
        fontWeight="800"
        fontSize="31"
        letterSpacing="-1"
      >
        <tspan fill={ORANGE}>BI</tspan>
        <tspan fill="#ffffff">OS</tspan>
      </text>
      <text
        x="66"
        y="48"
        textAnchor="middle"
        fontFamily="var(--font-schibsted), system-ui, sans-serif"
        fontWeight="600"
        fontSize="8"
        letterSpacing="3.6"
        fill="#ffffff"
        opacity="0.88"
      >
        EXPERTISE
      </text>
    </svg>
  );
}
