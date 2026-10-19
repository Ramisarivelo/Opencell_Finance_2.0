"use client";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { useFormat } from "@/i18n/use-format";
import type { ForecastResult } from "../engine/forecast/generate";
import { totalExVat } from "./generate";
import { type BillingSettings, selectedScenarios } from "./steps";

type Props = {
  settings: BillingSettings;
  onChange: (settings: BillingSettings) => void;
  available: string[];
  labels: Record<string, string>;
  /** Résultat pour l'ensemble des scénarios retenus (résumé en direct). */
  result: ForecastResult | null;
};

export function StepSettings({ settings, onChange, available, labels, result }: Props) {
  const t = useTranslations("billing");
  const f = useFormat();
  const chosen = selectedScenarios(settings, available);
  const all = settings.scenarios === "all";
  const toggle = (code: string, on: boolean) => {
    const next = on ? [...chosen, code] : chosen.filter((c) => c !== code);
    onChange({ ...settings, scenarios: available.filter((c) => next.includes(c)) });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <fieldset className="glass space-y-3 p-4 md:p-5" data-float>
          <legend className="sr-only">{t("settings.scenarios.title")}</legend>
          <h3 className="font-heading text-base font-semibold text-ink">{t("settings.scenarios.title")}</h3>
          <RadioGroup
            value={all ? "all" : "some"}
            onValueChange={(value) =>
              onChange({
                ...settings,
                scenarios: value === "all" ? "all" : chosen.length ? chosen : [...available],
              })
            }
            aria-label={t("settings.scenarios.title")}
            className="gap-2.5"
          >
            {/* biome-ignore lint/a11y/noLabelWithoutControl: le contrôle Base UI est dans le label */}
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink">
              <RadioGroupItem value="all" />
              {t("settings.scenarios.all", { count: available.length })}
            </label>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: le contrôle Base UI est dans le label */}
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-ink">
              <RadioGroupItem value="some" />
              {t("settings.scenarios.choose")}
            </label>
          </RadioGroup>
          {!all && (
            <ul className="grid gap-2 sm:grid-cols-2">
              {available.map((code) => (
                <li key={code}>
                  {/* biome-ignore lint/a11y/noLabelWithoutControl: le contrôle Base UI est dans le label */}
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border px-3 py-2 text-sm text-ink has-[[data-checked]]:border-brand has-[[data-checked]]:bg-brand-tint/60">
                    <Checkbox
                      checked={chosen.includes(code)}
                      onCheckedChange={(on) => toggle(code, on === true)}
                    />
                    <span className="figure text-xs text-muted-foreground">{code}</span>
                    <span className="truncate">{labels[code] ?? code}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {chosen.length === 0 && (
            <p role="alert" className="text-sm text-destructive">
              {t("settings.scenarios.none")}
            </p>
          )}
        </fieldset>

        <fieldset className="glass space-y-3 p-4 md:p-5" data-float>
          <legend className="sr-only">{t("settings.delay.title")}</legend>
          <h3 className="font-heading text-base font-semibold text-ink">{t("settings.delay.title")}</h3>
          <RadioGroup
            value={settings.paymentDelayMode}
            onValueChange={(value) =>
              onChange({ ...settings, paymentDelayMode: value === "global" ? "global" : "customer" })
            }
            aria-label={t("settings.delay.title")}
            className="gap-3"
          >
            {(["customer", "global"] as const).map((mode) => (
              // biome-ignore lint/a11y/noLabelWithoutControl: le contrôle Base UI est dans le label
              <label key={mode} className="flex cursor-pointer items-start gap-2.5">
                <RadioGroupItem value={mode} className="mt-0.5" />
                <span className="text-sm">
                  <span className="block font-medium text-ink">{t(`settings.delay.${mode}.title`)}</span>
                  <span className="block text-xs text-muted-foreground">
                    {t(`settings.delay.${mode}.hint`)}
                  </span>
                </span>
              </label>
            ))}
            {/* biome-ignore lint/a11y/noLabelWithoutControl: le contrôle Base UI est dans le label */}
            <label className="flex cursor-not-allowed items-start gap-2.5 opacity-60">
              <RadioGroupItem value="model" disabled className="mt-0.5" />
              <span className="text-sm">
                <span className="flex items-center gap-2 font-medium text-ink">
                  {t("settings.delay.model.title")}
                  <Badge variant="info">{t("settings.delay.soon")}</Badge>
                </span>
                <span className="block text-xs text-muted-foreground">{t("settings.delay.model.hint")}</span>
              </span>
            </label>
          </RadioGroup>
        </fieldset>

        <div className="glass flex items-start justify-between gap-4 p-4 md:p-5" data-float>
          <label htmlFor="billing-strict" className="min-w-0 cursor-pointer">
            <span className="block font-heading text-base font-semibold text-ink">{t("export.strict")}</span>
            <span className="block text-xs text-muted-foreground">{t("settings.strictHint")}</span>
          </label>
          <Switch
            id="billing-strict"
            checked={settings.strict}
            onCheckedChange={(strict) => onChange({ ...settings, strict })}
          />
        </div>
      </div>

      <aside className="glass h-fit space-y-3 p-4 md:p-5 lg:sticky lg:top-40" aria-live="polite" data-float>
        <h3 className="font-heading text-base font-semibold text-ink">{t("settings.summary.title")}</h3>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("settings.summary.scenarios")}</dt>
            <dd className="text-right text-ink">{chosen.join(", ") || "—"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("settings.summary.rows")}</dt>
            <dd className="figure text-right text-ink">
              {result ? f.number(result.metadata.generatedRows, 0) : "—"}
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("settings.summary.total")}</dt>
            <dd className="figure text-right text-ink">{result ? f.money(totalExVat(result), 0) : "—"}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("settings.summary.delay")}</dt>
            <dd className="text-right text-ink">{t(`settings.delay.${settings.paymentDelayMode}.short`)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t("settings.summary.strict")}</dt>
            <dd className="text-right text-ink">
              {settings.strict ? t("settings.summary.yes") : t("settings.summary.no")}
            </dd>
          </div>
        </dl>
        {result && !result.metadata.complete && (
          <p className="text-xs text-warning">{t("settings.summary.incomplete")}</p>
        )}
      </aside>
    </div>
  );
}
