"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { IsoMonth } from "@/lib/core/dates";
import { cn } from "@/lib/utils";
import type { MonthBridge } from "../engine/scenario";
import type { MovementType } from "../engine/schema";
import { useMrrFormat } from "./format";

/**
 * Graphiques du tableau de bord (recharts), valeurs en euros entiers.
 *
 * - courbe MRR : trait plein pour les mois RÉELS (≤ clôture), pointillé plus clair pour la
 *   PRÉVISION, repère vertical « Clôture », animation d'entrée courte (désactivée si
 *   `prefers-reduced-motion`) ;
 * - histogramme empilé : report, New, Upsell au-dessus de zéro ; Downsell et Churn sous l'axe.
 *
 * Couleurs : jetons de la charte pour l'ossature, quatre teintes catégorielles validées
 * (écart colorimétrique normal et daltonisme) pour les mouvements ; la légende nomme chaque série
 * (jamais la couleur seule) et le tableau du pont en dessous donne les mêmes chiffres.
 */

const STYLE = `
.mrr-charts{--mv-carry:#a3b0ab;--mv-new:#1f8a5b;--mv-react:#7a4fc4;--mv-upsell:#2f6fd0;--mv-downsell:#d99a1e;--mv-churn:#c0392b;--mv-line:var(--navy);--mv-zero:rgb(20 32 29 / .45)}
.dark .mrr-charts{--mv-carry:#5f6d68;--mv-new:#2fa874;--mv-react:#a283e0;--mv-upsell:#5b8fe0;--mv-downsell:#c4871a;--mv-churn:#d4504a;--mv-line:#9db7e0;--mv-zero:rgb(255 255 255 / .45)}
.mrr-charts .recharts-cartesian-axis-tick-value{font-size:11px;fill:var(--muted-foreground)}
.mrr-charts .recharts-bar-rectangle{cursor:pointer}
@media (prefers-reduced-motion:reduce){.mrr-charts *{animation:none!important;transition:none!important}}
`;

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const listener = () => setReduced(query.matches);
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, []);
  return reduced;
}

const MOVEMENT_COLORS: Record<MovementType, string> = {
  New: "var(--mv-new)",
  Reactivation: "var(--mv-react)",
  Upsell: "var(--mv-upsell)",
  Downsell: "var(--mv-downsell)",
  Churn: "var(--mv-churn)",
};
export const MOVEMENT_DOT: Record<MovementType, string> = MOVEMENT_COLORS;

/** Graduations régulières (pas 1 / 2 / 2,5 / 5 × 10ⁿ) autour des valeurs, jamais sous zéro. */
function niceScale(values: number[], count = 5): { domain: [number, number]; ticks: number[] } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max((max - min) * 0.12, max * 0.02, 1);
  const lowest = Math.max(0, min - pad);
  const raw = Math.max(max + pad - lowest, 1) / (count - 1);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].map((s) => s * magnitude).find((s) => s >= raw) ?? 10 * magnitude) || 1;
  const lo = Math.floor(lowest / step) * step;
  const hi = Math.ceil((max + pad) / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t));
  return { domain: [lo, hi], ticks };
}

function LegendItem({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <svg width="22" height="8" aria-hidden="true" className="shrink-0">
        {dashed ? (
          <line
            x1="1"
            y1="4"
            x2="21"
            y2="4"
            stroke={color}
            strokeWidth="2"
            strokeDasharray="4 3"
            opacity=".8"
          />
        ) : (
          <line x1="1" y1="4" x2="21" y2="4" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
        )}
      </svg>
      {label}
    </span>
  );
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: color }} aria-hidden />
      {label}
    </span>
  );
}

function ChartCard({
  title,
  hint,
  legend,
  actions,
  children,
  className,
}: {
  title: string;
  hint?: string;
  legend: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("mrr-charts glass flex min-w-0 flex-col gap-3 p-4", className)}>
      <style>{STYLE}</style>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-heading text-base font-semibold text-ink">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
        </div>
        {actions}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">{legend}</div>
      {children}
    </section>
  );
}

// ——— Courbe d'évolution du MRR ———

type TooltipPoint = { payload?: { month: IsoMonth; actual: boolean; value: number; delta: number | null } };

function LineTooltip({ active, payload }: { active?: boolean; payload?: TooltipPoint[] }) {
  const t = useTranslations("mrr");
  const { f, eur, signedEur } = useMrrFormat();
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="rounded-lg bg-popover px-3 py-2 text-xs shadow-md ring-1 ring-foreground/10">
      <div className="flex items-center gap-2">
        <span className="font-medium text-ink">{f.month(point.month, true)}</span>
        <span
          className={cn(
            "rounded px-1.5 py-px text-[10px] font-medium",
            point.actual ? "bg-info-tint text-info" : "bg-warning-tint text-warning",
          )}
        >
          {point.actual ? t("shared.actual") : t("shared.forecast")}
        </span>
      </div>
      <div className="figure mt-1 text-sm text-ink">{eur(point.value)}</div>
      {point.delta !== null && (
        <div
          className={cn(
            "figure",
            point.delta === 0
              ? "text-muted-foreground"
              : point.delta > 0
                ? "text-success"
                : "text-destructive",
          )}
        >
          {t("charts.line.vsPrevious", { amount: signedEur(point.delta) })}
        </div>
      )}
      <div className="mt-1 text-muted-foreground">{t("charts.line.clickHint")}</div>
    </div>
  );
}

export function MrrLineChart({
  months,
  closingMonth,
  onSelectMonth,
}: {
  months: MonthBridge[];
  closingMonth: IsoMonth;
  onSelectMonth: (month: IsoMonth) => void;
}) {
  const t = useTranslations("mrr");
  const { f, shortMonth } = useMrrFormat();
  const reduced = useReducedMotion();
  const id = useId();
  const data = months.map((bridge, index) => {
    const value = Number(bridge.closing.toFixed(0));
    const previous = index > 0 ? Number(months[index - 1].closing.toFixed(0)) : null;
    return {
      month: bridge.month,
      label: shortMonth(bridge.month),
      actual: bridge.actual,
      value,
      delta: previous === null ? null : value - previous,
      real: bridge.month <= closingMonth ? value : null,
      forecast: bridge.month >= closingMonth ? value : null,
    };
  });
  const scale = niceScale(data.map((d) => d.value));
  const lastForecast = data[data.length - 1]?.month;
  const closingIndex = data.find((d) => d.month === closingMonth);
  const summary = t("charts.line.summary", {
    from: f.month(data[0]?.month),
    to: f.month(lastForecast),
    closing: f.month(closingMonth),
  });
  return (
    <ChartCard
      title={t("charts.line.title")}
      hint={t("charts.line.hint")}
      legend={
        <>
          <LegendItem
            color="var(--mv-line)"
            label={t("charts.line.legendActual", { closing: f.month(closingMonth) })}
          />
          <LegendItem color="var(--mv-line)" label={t("shared.forecast")} dashed />
        </>
      }
    >
      <div role="img" aria-label={summary} className="h-[280px] w-full">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart
            data={data}
            margin={{ top: 18, right: 12, bottom: 0, left: 0 }}
            onClick={(state) => {
              const month = (state as { activeLabel?: string } | null)?.activeLabel;
              const found = data.find((d) => d.label === month);
              if (found) onSelectMonth(found.month);
            }}
          >
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={14} />
            <YAxis
              width={58}
              tickLine={false}
              axisLine={false}
              tickFormatter={(value: number) =>
                `${value < 0 ? "−" : ""}${Math.abs(value) >= 1000 ? t("charts.axisThousands", { value: f.number(Math.abs(value) / 1000, 0) }) : t("charts.axisUnits", { value: f.number(Math.abs(value), 0) })}`
              }
              domain={scale.domain}
              ticks={scale.ticks}
            />
            {closingIndex && lastForecast && lastForecast > closingMonth && (
              <ReferenceArea
                x1={closingIndex.label}
                x2={data[data.length - 1].label}
                fill="var(--muted)"
                fillOpacity={0.6}
                ifOverflow="hidden"
              />
            )}
            {closingIndex && (
              <ReferenceLine
                x={closingIndex.label}
                stroke="var(--brand)"
                strokeDasharray="3 3"
                label={{
                  value: t("shared.closing"),
                  position: "top",
                  fill: "var(--brand-text)",
                  fontSize: 11,
                }}
              />
            )}
            <Tooltip
              content={<LineTooltip />}
              cursor={{ stroke: "var(--ink-2)", strokeWidth: 1, strokeDasharray: "2 2" }}
            />
            <Line
              id={`${id}-forecast`}
              name={t("shared.forecast")}
              dataKey="forecast"
              type="monotone"
              stroke="var(--mv-line)"
              strokeWidth={2}
              strokeDasharray="6 4"
              strokeOpacity={0.75}
              dot={false}
              activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }}
              connectNulls={false}
              isAnimationActive={!reduced}
              animationBegin={350}
              animationDuration={800}
              animationEasing="ease-out"
            />
            <Line
              id={`${id}-real`}
              name={t("shared.actual")}
              dataKey="real"
              type="monotone"
              stroke="var(--mv-line)"
              strokeWidth={2.75}
              strokeLinecap="round"
              dot={false}
              activeDot={{ r: 4.5, stroke: "var(--card)", strokeWidth: 2 }}
              connectNulls={false}
              isAnimationActive={!reduced}
              animationDuration={900}
              animationEasing="ease-out"
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </ChartCard>
  );
}

// ——— Histogramme de la décomposition mensuelle ———

type BarPoint = {
  month: IsoMonth;
  label: string;
  actual: boolean;
  carry: number;
  newMrr: number;
  reactivation: number;
  upsell: number;
  downsell: number;
  churn: number;
};

function BarTooltip({ active, payload }: { active?: boolean; payload?: { payload?: BarPoint }[] }) {
  const t = useTranslations("mrr");
  const { f, eur } = useMrrFormat();
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  const rows: [string, string, number][] = [
    [t("shared.carryOver"), "var(--mv-carry)", point.carry],
    [t("shared.movementTypes.New"), MOVEMENT_COLORS.New, point.newMrr],
    [t("shared.movementTypes.Reactivation"), MOVEMENT_COLORS.Reactivation, point.reactivation],
    [t("shared.movementTypes.Upsell"), MOVEMENT_COLORS.Upsell, point.upsell],
    [t("shared.movementTypes.Downsell"), MOVEMENT_COLORS.Downsell, point.downsell],
    [t("shared.movementTypes.Churn"), MOVEMENT_COLORS.Churn, point.churn],
  ];
  const total = point.carry + point.newMrr + point.reactivation + point.upsell;
  return (
    <div className="min-w-44 rounded-lg bg-popover px-3 py-2 text-xs shadow-md ring-1 ring-foreground/10">
      <div className="flex items-center gap-2">
        <span className="font-medium text-ink">{f.month(point.month, true)}</span>
        <span
          className={cn(
            "rounded px-1.5 py-px text-[10px] font-medium",
            point.actual ? "bg-info-tint text-info" : "bg-warning-tint text-warning",
          )}
        >
          {point.actual ? t("shared.actual") : t("shared.forecast")}
        </span>
      </div>
      <ul className="mt-1.5 space-y-0.5">
        {rows.map(([label, color, value]) => (
          <li key={label} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span className="size-2 rounded-[2px]" style={{ background: color }} aria-hidden />
              {label}
            </span>
            <span className="figure text-ink">{value === 0 ? "—" : eur(value)}</span>
          </li>
        ))}
      </ul>
      <div className="mt-1.5 flex items-center justify-between gap-4 border-t pt-1.5">
        <span className="text-muted-foreground">{t("charts.bars.closingMrr")}</span>
        <span className="figure font-medium text-ink">{eur(total)}</span>
      </div>
    </div>
  );
}

export function MovementsChart({
  months,
  closingMonth,
  onSelect,
}: {
  months: MonthBridge[];
  closingMonth: IsoMonth;
  onSelect: (month: IsoMonth, type: MovementType | "all") => void;
}) {
  const t = useTranslations("mrr");
  const { f, shortMonth } = useMrrFormat();
  const reduced = useReducedMotion();
  const [withCarry, setWithCarry] = useState(true);
  const data: BarPoint[] = months.slice(1).map((bridge) => ({
    month: bridge.month,
    label: shortMonth(bridge.month),
    actual: bridge.month <= closingMonth,
    carry: withCarry ? Number(bridge.carryOver.toFixed(0)) : 0,
    newMrr: Number(bridge.newMrr.toFixed(0)),
    reactivation: Number(bridge.reactivation.toFixed(0)),
    upsell: Number(bridge.upsell.toFixed(0)),
    downsell: Number(bridge.downsell.toFixed(0)),
    churn: Number(bridge.churn.toFixed(0)),
  }));
  const gap = { stroke: "var(--card)", strokeWidth: 1.5 };
  const bar = (
    key: keyof BarPoint,
    type: MovementType | "all",
    fill: string,
    radius?: [number, number, number, number],
  ) => (
    <Bar
      key={key}
      dataKey={key}
      stackId="mrr"
      fill={fill}
      {...gap}
      radius={radius}
      isAnimationActive={!reduced}
      animationDuration={700}
      animationEasing="ease-out"
      onClick={(entry) => {
        const month = (entry as unknown as { payload?: BarPoint }).payload?.month;
        if (month) onSelect(month, type);
      }}
    />
  );
  return (
    <ChartCard
      title={t("charts.bars.title")}
      hint={t("charts.bars.hint")}
      actions={
        <button
          type="button"
          onClick={() => setWithCarry((v) => !v)}
          aria-pressed={!withCarry}
          className="rounded-md border border-input bg-secondary px-2 py-1 text-xs text-ink-2 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {withCarry ? t("charts.bars.hideCarry") : t("charts.bars.showCarry")}
        </button>
      }
      legend={
        <>
          {withCarry && <Swatch color="var(--mv-carry)" label={t("shared.carryOver")} />}
          <Swatch color={MOVEMENT_COLORS.New} label={t("shared.movementTypes.New")} />
          <Swatch color={MOVEMENT_COLORS.Reactivation} label={t("shared.movementTypes.Reactivation")} />
          <Swatch color={MOVEMENT_COLORS.Upsell} label={t("shared.movementTypes.Upsell")} />
          <Swatch color={MOVEMENT_COLORS.Downsell} label={t("shared.movementTypes.Downsell")} />
          <Swatch color={MOVEMENT_COLORS.Churn} label={t("shared.movementTypes.Churn")} />
        </>
      }
    >
      <div role="img" aria-label={t("charts.bars.ariaLabel")} className="h-[280px] w-full">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            data={data}
            margin={{ top: 18, right: 8, bottom: 0, left: 0 }}
            stackOffset="sign"
            barCategoryGap="22%"
          >
            <CartesianGrid stroke="var(--line)" vertical={false} />
            <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={14} />
            <YAxis
              width={58}
              tickLine={false}
              axisLine={false}
              tickFormatter={(value: number) =>
                `${value < 0 ? "−" : ""}${Math.abs(value) >= 1000 ? t("charts.axisThousands", { value: f.number(Math.abs(value) / 1000, 0) }) : t("charts.axisUnits", { value: f.number(Math.abs(value), 0) })}`
              }
            />
            <ReferenceLine y={0} stroke="var(--mv-zero)" strokeWidth={1} />
            {closingMonth && data.some((d) => d.month === closingMonth) && (
              <ReferenceLine
                x={shortMonth(closingMonth)}
                stroke="var(--brand)"
                strokeDasharray="3 3"
                label={{
                  value: t("shared.closing"),
                  position: "top",
                  fill: "var(--brand-text)",
                  fontSize: 11,
                }}
              />
            )}
            <Tooltip content={<BarTooltip />} cursor={{ fill: "var(--muted)", fillOpacity: 0.7 }} />
            {withCarry && bar("carry", "all", "var(--mv-carry)")}
            {bar("newMrr", "New", MOVEMENT_COLORS.New)}
            {bar("reactivation", "Reactivation", MOVEMENT_COLORS.Reactivation)}
            {bar("upsell", "Upsell", MOVEMENT_COLORS.Upsell, [3, 3, 0, 0])}
            {bar("downsell", "Downsell", MOVEMENT_COLORS.Downsell)}
            {bar("churn", "Churn", MOVEMENT_COLORS.Churn, [0, 0, 3, 3])}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartCard>
  );
}
