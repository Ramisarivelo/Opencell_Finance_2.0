"use client";

import { Layers } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { cn } from "@/lib/utils";
import type { Scenario } from "../engine/model";

/**
 * Portée d'une modification : le scénario affiché, tous les scénarios, ou une sélection de scénarios.
 * Utilisé par la saisie des mouvements MRR et par les Professional Services.
 */
export type ScopeChoice = { mode: "current" | "all" | "custom"; ids: string[] };

export const CURRENT_SCOPE: ScopeChoice = { mode: "current", ids: [] };

/** Scénarios visés par un choix de portée (le scénario affiché pour « current »). */
export function scopeTargets(choice: ScopeChoice, currentId: string, scenarios: Scenario[]): string[] {
  if (choice.mode === "all") return scenarios.map((s) => s.id);
  if (choice.mode === "custom") {
    const known = new Set(scenarios.map((s) => s.id));
    return choice.ids.filter((id) => known.has(id));
  }
  return [currentId];
}

export function ScenarioScope({
  scenarios,
  currentId,
  value,
  onChange,
  disabled,
  className,
}: {
  scenarios: Scenario[];
  currentId: string;
  value: ScopeChoice;
  onChange: (value: ScopeChoice) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("mrr.scope");
  const name = useId();
  if (scenarios.length < 2) return null;
  const current = scenarios.find((s) => s.id === currentId);
  const targets = scopeTargets(value, currentId, scenarios);
  const options: { mode: ScopeChoice["mode"]; label: string }[] = [
    { mode: "current", label: t("current", { code: current?.code ?? "" }) },
    { mode: "all", label: t("all", { count: scenarios.length }) },
    { mode: "custom", label: t("custom") },
  ];
  return (
    <fieldset className={cn("min-w-0 space-y-2", className)} disabled={disabled}>
      <legend className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
        <Layers className="size-3.5 text-muted-foreground" aria-hidden strokeWidth={1.8} /> {t("legend")}
      </legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((option) => (
          <label
            key={option.mode}
            className={cn(
              "cursor-pointer rounded-md border px-2.5 py-1 text-xs transition-colors",
              value.mode === option.mode
                ? "border-brand bg-brand-tint font-medium text-brand-text"
                : "border-input text-ink-2 hover:bg-accent",
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value.mode === option.mode}
              onChange={() =>
                onChange({
                  mode: option.mode,
                  // En passant à « Choisir », on part du scénario affiché.
                  ids: option.mode === "custom" && value.ids.length === 0 ? [currentId] : value.ids,
                })
              }
            />
            {option.label}
          </label>
        ))}
      </div>
      {value.mode === "custom" && (
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 pl-0.5">
          {scenarios.map((scenario) => (
            <label key={scenario.id} className="flex items-center gap-1.5 text-xs text-ink-2">
              <input
                type="checkbox"
                className="accent-[var(--brand)]"
                checked={value.ids.includes(scenario.id)}
                onChange={(e) =>
                  onChange({
                    mode: "custom",
                    ids: e.target.checked
                      ? [...value.ids, scenario.id]
                      : value.ids.filter((id) => id !== scenario.id),
                  })
                }
              />
              <span className="font-medium">{scenario.code}</span>
              <span className="text-muted-foreground">{scenario.label}</span>
            </label>
          ))}
        </div>
      )}
      {value.mode === "custom" && targets.length === 0 && <p className="text-xs text-warning">{t("none")}</p>}
      {value.mode !== "current" && targets.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("summary", {
            count: targets.length,
            list: scenarios
              .filter((s) => targets.includes(s.id))
              .map((s) => s.code)
              .join(", "),
          })}
        </p>
      )}
    </fieldset>
  );
}
