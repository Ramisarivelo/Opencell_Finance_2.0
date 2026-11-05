/** Étapes de l'assistant Base de facturation : état d'achèvement et verrouillage (logique pure). */

export const STEP_IDS = ["source", "check", "settings", "generate"] as const;
export type StepId = (typeof STEP_IDS)[number];

export type StepInputs = {
  hasSource: boolean;
  /** Mois de clôture valide (YYYY-MM). */
  closingValid: boolean;
  /** Calcul exécuté sans exception. */
  computed: boolean;
  blockingCount: number;
  selectedScenarios: number;
};

export function stepStates(input: StepInputs) {
  const complete: Record<StepId, boolean> = {
    source: input.hasSource && input.closingValid,
    check: false,
    settings: false,
    generate: false,
  };
  complete.check = complete.source && input.computed && input.blockingCount === 0;
  complete.settings = complete.check && input.selectedScenarios > 0;
  // La dernière étape n'a pas de sortie : elle est « terminée » après un export ou une publication.
  const locked: Record<StepId, boolean> = {
    source: false,
    check: !complete.source,
    settings: !complete.check,
    generate: !complete.settings,
  };
  return { complete, locked };
}

export function nextStep(id: StepId): StepId | null {
  return STEP_IDS[STEP_IDS.indexOf(id) + 1] ?? null;
}
export function previousStep(id: StepId): StepId | null {
  return STEP_IDS[STEP_IDS.indexOf(id) - 1] ?? null;
}

export type BillingSettings = {
  /** Vide = tous les scénarios. */
  scenarios: string[] | "all";
  paymentDelayMode: "customer" | "global" | "model";
  strict: boolean;
};
export const DEFAULT_SETTINGS: BillingSettings = {
  scenarios: "all",
  paymentDelayMode: "customer",
  strict: true,
};

/** Relit les réglages mémorisés en session ; toute valeur inattendue revient au défaut. */
export function parseSettings(raw: unknown, available: string[]): BillingSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_SETTINGS;
  const value = raw as Record<string, unknown>;
  const scenarios =
    Array.isArray(value.scenarios) && value.scenarios.every((s) => typeof s === "string")
      ? (value.scenarios as string[]).filter((s) => available.includes(s))
      : "all";
  return {
    scenarios: scenarios === "all" || scenarios.length === 0 ? "all" : scenarios,
    paymentDelayMode:
      value.paymentDelayMode === "global" || value.paymentDelayMode === "model"
        ? value.paymentDelayMode
        : "customer",
    strict: typeof value.strict === "boolean" ? value.strict : true,
  };
}

export function selectedScenarios(settings: BillingSettings, available: string[]): string[] {
  return settings.scenarios === "all"
    ? available
    : available.filter((s) => (settings.scenarios as string[]).includes(s));
}
