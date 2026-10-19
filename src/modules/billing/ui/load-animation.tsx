"use client";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export type LoadPhase = "idle" | "reading" | "done" | "error";

const R = 20;
const C = 2 * Math.PI * R;

/**
 * Pastille d'import : un arc tourne pendant la lecture, se ferme en cercle à la fin, puis le
 * cercle se transforme en coche (trait dessiné). Erreur : croix. Les animations GSAP sont
 * ignorées avec prefers-reduced-motion : l'état final est affiché directement.
 */
export function LoadAnimation({
  phase,
  label,
  className,
}: {
  phase: LoadPhase;
  label: string;
  className?: string;
}) {
  const arcRef = useRef<SVGCircleElement>(null);
  const markRef = useRef<SVGPathElement>(null);
  const groupRef = useRef<SVGGElement>(null);

  useEffect(() => {
    const arc = arcRef.current;
    const mark = markRef.current;
    const group = groupRef.current;
    if (!arc || !mark || !group) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let revert = () => {};
    let disposed = false;
    (async () => {
      const { gsap } = await import("gsap");
      if (disposed) return;
      const ctx = gsap.context(() => {
        const markLength = mark.getTotalLength?.() ?? 30;
        gsap.set(mark, {
          strokeDasharray: markLength,
          strokeDashoffset: phase === "done" || phase === "error" ? 0 : markLength,
        });
        if (phase === "reading") {
          gsap.set(arc, { strokeDasharray: `${C * 0.28} ${C}`, strokeDashoffset: 0, opacity: 1 });
          if (!reduced) {
            gsap.to(group, { rotation: 360, svgOrigin: "24 24", duration: 1.1, ease: "none", repeat: -1 });
            gsap.fromTo(
              arc,
              { strokeDasharray: `${C * 0.12} ${C}` },
              {
                strokeDasharray: `${C * 0.5} ${C}`,
                duration: 0.9,
                ease: "sine.inOut",
                yoyo: true,
                repeat: -1,
              },
            );
          }
        } else if (phase === "done" || phase === "error") {
          gsap.set(group, { rotation: 0 });
          if (reduced) {
            gsap.set(arc, { strokeDasharray: `${C} ${C}`, strokeDashoffset: 0 });
          } else {
            gsap
              .timeline()
              .to(arc, { strokeDasharray: `${C} ${C}`, duration: 0.35, ease: "power2.out" })
              .fromTo(
                mark,
                { strokeDashoffset: markLength },
                { strokeDashoffset: 0, duration: 0.35, ease: "power2.out" },
                "-=0.05",
              )
              .fromTo(
                group,
                { scale: 0.92, svgOrigin: "24 24" },
                { scale: 1, duration: 0.4, ease: "back.out(2.2)" },
                "<",
              );
          }
        } else {
          gsap.set(group, { rotation: 0 });
          gsap.set(arc, { strokeDasharray: `0 ${C}`, opacity: 0.4 });
        }
      });
      revert = () => ctx.revert();
    })().catch(() => {});
    return () => {
      disposed = true;
      revert();
    };
  }, [phase]);

  const tone = phase === "error" ? "text-destructive" : phase === "done" ? "text-success" : "text-brand";
  return (
    <svg
      viewBox="0 0 48 48"
      role="img"
      aria-label={label}
      className={cn("size-12 shrink-0", tone, className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="24" cy="24" r={R} className="text-border" stroke="currentColor" opacity="0.7" />
      <g ref={groupRef}>
        <circle
          ref={arcRef}
          cx="24"
          cy="24"
          r={R}
          strokeDasharray={`${C} ${C}`}
          transform="rotate(-90 24 24)"
        />
      </g>
      <path
        ref={markRef}
        d={phase === "error" ? "M17 17 L31 31 M31 17 L17 31" : "M16 25 L22 31 L33 18"}
        strokeDasharray="40"
        strokeDashoffset={phase === "done" || phase === "error" ? 0 : 40}
      />
    </svg>
  );
}
