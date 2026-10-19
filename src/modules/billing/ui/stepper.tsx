"use client";
import { Check, ChevronLeft, ChevronRight, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { nextStep, previousStep, STEP_IDS, type StepId } from "./steps";

export type StepDef = {
  id: StepId;
  complete: boolean;
  locked: boolean;
  /** Ligne d'état sous le titre dans l'en-tête (facultatif). */
  status?: string;
  children: ReactNode;
};

const sectionId = (id: StepId) => `billing-step-${id}`;

/**
 * Parcours en 4 étapes piloté par le défilement.
 * - En-tête collant : numéros, titres, ligne de progression qui se remplit avec le défilement.
 * - Chaque étape est une section pleine hauteur ; GSAP + ScrollTrigger (chargés côté client,
 *   à la demande) lient au défilement l'apparition du panneau, la parallaxe du titre et la
 *   progression. Aucun épinglage : les étapes ont une hauteur variable (tableaux, explorateur)
 *   et l'épinglage provoquerait des sauts.
 * - Sans animation (prefers-reduced-motion, ou GSAP indisponible) : sections empilées ; la
 *   navigation (en-tête cliquable, Précédent / Suivant, aria-current) fonctionne identiquement.
 */
export function Stepper({ steps }: { steps: StepDef[] }) {
  const t = useTranslations("billing");
  const rootRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<StepId>("source");
  const reducedRef = useRef(false);
  const stateRef = useRef(steps);
  stateRef.current = steps;

  const goTo = useCallback((id: StepId) => {
    const states = stateRef.current;
    const target = states.find((s) => s.id === id);
    // Une étape verrouillée renvoie vers la première étape à terminer.
    const destination = target?.locked ? (states.find((s) => !s.complete)?.id ?? id) : id;
    const node = document.getElementById(sectionId(destination));
    if (!node) return;
    node.scrollIntoView({ behavior: reducedRef.current ? "auto" : "smooth", block: "start" });
    const heading = node.querySelector<HTMLElement>("[data-step-heading]");
    window.setTimeout(() => heading?.focus({ preventScroll: true }), reducedRef.current ? 0 : 450);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let disposed = false;
    let cleanup = () => {};
    reducedRef.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    (async () => {
      const [{ gsap }, { ScrollTrigger }] = await Promise.all([import("gsap"), import("gsap/ScrollTrigger")]);
      if (disposed) return;
      gsap.registerPlugin(ScrollTrigger);
      const reduced = reducedRef.current;
      const sections = STEP_IDS.map((id) => document.getElementById(sectionId(id)));
      const ctx = gsap.context(() => {
        // Étape active : la section qui croise la ligne à 55 % de la hauteur de la fenêtre.
        sections.forEach((section, index) => {
          if (!section) return;
          ScrollTrigger.create({
            trigger: section,
            start: "top 55%",
            end: "bottom 55%",
            onToggle: (self) => {
              if (self.isActive) setActive(STEP_IDS[index]);
            },
          });
        });
        // Ligne de progression : (étape + avancement dans l'étape) / nombre d'étapes.
        const fill = fillRef.current;
        const update = () => {
          if (!fill) return;
          const line = window.innerHeight * 0.55;
          let value = 0;
          sections.forEach((section, index) => {
            if (!section) return;
            const rect = section.getBoundingClientRect();
            if (rect.top <= line) {
              const progress = Math.min(1, Math.max(0, (line - rect.top) / Math.max(1, rect.height)));
              value = (index + progress) / sections.length;
            }
          });
          gsap.to(fill, {
            scaleX: Math.max(0.02, value),
            duration: reduced ? 0 : 0.4,
            ease: "power3.out",
            overwrite: "auto",
          });
        };
        ScrollTrigger.create({
          trigger: root,
          start: "top bottom",
          end: "bottom top",
          onUpdate: update,
          onRefresh: update,
        });
        update();

        if (!reduced) {
          sections.forEach((section) => {
            if (!section) return;
            const panel = section.querySelector<HTMLElement>("[data-panel]");
            const title = section.querySelector<HTMLElement>("[data-parallax]");
            if (panel) {
              // Apparition : le panneau monte et se révèle (jamais invisible : opacité ≥ 0,3).
              gsap.fromTo(
                panel,
                { y: 48, opacity: 0.3 },
                {
                  y: 0,
                  opacity: 1,
                  ease: "none",
                  scrollTrigger: { trigger: section, start: "top 92%", end: "top 48%", scrub: 0.5 },
                },
              );
              // Sortie : léger fondu quand la section remonte sous l'en-tête.
              gsap.fromTo(
                panel,
                { opacity: 1 },
                {
                  opacity: 0.55,
                  immediateRender: false,
                  ease: "none",
                  scrollTrigger: { trigger: section, start: "bottom 38%", end: "bottom 8%", scrub: 0.5 },
                },
              );
            }
            if (title) {
              gsap.fromTo(
                title,
                { y: 28 },
                {
                  y: -20,
                  ease: "none",
                  scrollTrigger: { trigger: section, start: "top bottom", end: "bottom top", scrub: 0.6 },
                },
              );
            }
            // Cartes en verre : décalage progressif, très léger.
            section.querySelectorAll<HTMLElement>("[data-float]").forEach((card, i) => {
              gsap.fromTo(
                card,
                { y: 14 + (i % 3) * 8 },
                {
                  y: -(6 + (i % 3) * 4),
                  ease: "none",
                  scrollTrigger: { trigger: section, start: "top bottom", end: "bottom top", scrub: 0.8 },
                },
              );
            });
          });
        }
      }, root);
      // Le contenu change de hauteur (tableaux, étapes déverrouillées) : recalcul des positions.
      let timer = 0;
      const observer = new ResizeObserver(() => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => ScrollTrigger.refresh(), 150);
      });
      observer.observe(root);
      cleanup = () => {
        window.clearTimeout(timer);
        observer.disconnect();
        ctx.revert();
      };
    })().catch(() => {
      // GSAP indisponible : on reste sur les sections empilées, la navigation fonctionne.
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  return (
    <div ref={rootRef} className="relative pb-24">
      <nav
        aria-label={t("steps.nav")}
        className="glass sticky top-[3.75rem] z-20 mb-2 overflow-hidden bg-background/[0.985]"
      >
        <ol className="grid grid-cols-4">
          {steps.map((step, index) => {
            const current = active === step.id;
            return (
              <li key={step.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => goTo(step.id)}
                  aria-current={current ? "step" : undefined}
                  aria-disabled={step.locked || undefined}
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2.5 px-2.5 py-3 text-left outline-none transition-colors sm:px-4",
                    "focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                    current ? "text-ink" : "text-muted-foreground hover:text-ink",
                    step.locked && "cursor-not-allowed opacity-60",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "figure grid size-7 shrink-0 place-items-center rounded-full border text-xs font-medium transition-colors",
                      step.complete
                        ? "border-success bg-success-tint text-success"
                        : current
                          ? "border-brand bg-brand text-white"
                          : "border-border bg-background/60",
                    )}
                  >
                    {step.complete ? (
                      <Check className="size-3.5" strokeWidth={2.2} />
                    ) : step.locked ? (
                      <Lock className="size-3" strokeWidth={1.8} />
                    ) : (
                      index + 1
                    )}
                  </span>
                  <span className="hidden min-w-0 flex-col sm:flex">
                    <span className="truncate text-[13px] font-semibold">{t(`steps.${step.id}.title`)}</span>
                    <span className="hidden truncate text-xs text-muted-foreground md:block">
                      {step.status ?? t(`steps.${step.id}.short`)}
                    </span>
                  </span>
                  <span className="sr-only">
                    {step.complete ? t("steps.done") : step.locked ? t("steps.lockedSr") : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        <p className="truncate px-4 pt-0.5 pb-2.5 text-xs text-muted-foreground sm:hidden">
          {t("steps.progress", {
            current: STEP_IDS.indexOf(active) + 1,
            total: STEP_IDS.length,
            title: t(`steps.${active}.title`),
          })}
        </p>
        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-border/70" aria-hidden>
          <div ref={fillRef} className="h-full origin-left scale-x-[0.02] bg-brand will-change-transform" />
        </div>
      </nav>
      {steps.map((step, index) => {
        const previous = previousStep(step.id);
        const next = nextStep(step.id);
        return (
          <section
            key={step.id}
            id={sectionId(step.id)}
            aria-labelledby={`${sectionId(step.id)}-title`}
            data-locked={step.locked || undefined}
            className="scroll-mt-[8.25rem] py-8"
          >
            <div data-parallax className="mb-5">
              <h2
                id={`${sectionId(step.id)}-title`}
                data-step-heading
                tabIndex={-1}
                className="font-heading text-xl font-bold tracking-tight text-ink outline-none"
              >
                {index + 1}. {t(`steps.${step.id}.title`)}
              </h2>
              <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
                {t(`steps.${step.id}.description`)}
              </p>
            </div>
            <div data-panel className="space-y-4">
              {step.locked ? (
                <div className="relative" data-float>
                  <div aria-hidden className="grid gap-3 opacity-40 saturate-50 md:grid-cols-3">
                    <Skeleton className="h-24" />
                    <Skeleton className="h-24" />
                    <Skeleton className="h-24" />
                    <Skeleton className="h-32 md:col-span-3" />
                  </div>
                  <p className="glass absolute top-1/2 left-1/2 flex w-[min(92%,28rem)] -translate-x-1/2 -translate-y-1/2 items-center gap-2 px-4 py-3 text-sm text-ink-2">
                    <Lock className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
                    {t("steps.locked", {
                      step: STEP_IDS.indexOf(step.id),
                      title: t(`steps.${previous ?? step.id}.title`),
                    })}
                  </p>
                </div>
              ) : (
                step.children
              )}
              <div className="flex items-center justify-between gap-3 pt-2">
                {previous ? (
                  <Button variant="ghost" onClick={() => goTo(previous)}>
                    <ChevronLeft className="size-4" strokeWidth={1.8} />
                    {t("steps.back")}
                  </Button>
                ) : (
                  <span />
                )}
                {next && (
                  <Button
                    variant={active === step.id && step.complete ? "default" : "outline"}
                    disabled={!step.complete}
                    onClick={() => goTo(next)}
                  >
                    {t("steps.next")}
                    <ChevronRight className="size-4" strokeWidth={1.8} />
                  </Button>
                )}
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
}
