"use client";

import { ArrowDownRight, ArrowUpRight, ChevronRight, LockKeyhole, Minus, Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import type { VersionData } from "../engine/model";
import type { ScenarioComputation, Split, YearKpis } from "../engine/scenario";
import type { MovementType } from "../engine/schema";
import { MOVEMENT_DOT, MovementsChart, MrrLineChart } from "./charts";
import { signClass, useMrrFormat } from "./format";
import type { SheetTarget } from "./movement-sheet";

/**
 * Tableau de bord : KPI hiérarchisés (MRR et revenus en grand, quatre mouvements cliquables),
 * courbe d'évolution et histogramme de décomposition côte à côte (empilés sur mobile), pont du
 * MRR dont chaque cellule de mouvement ouvre l'éditeur du mois. Tous les chiffres sont entiers.
 */

function SplitBar({ split }: { split: Split }) {
  const t = useTranslations("mrr");
  const { f } = useMrrFormat();
  const actual = split.actual.abs();
  const forecast = split.forecast.abs();
  const sum = actual.plus(forecast);
  const pct = sum.isZero() ? 0 : Number(actual.div(sum).times(100).toFixed(0));
  return (
    <div
      className="mt-1 h-1 w-full overflow-hidden rounded-full bg-muted"
      role="img"
      aria-label={t("dashboard.splitAria", {
        actual: f.percent(pct / 100, 0),
        forecast: f.percent((100 - pct) / 100, 0),
      })}
    >
      <div className="h-full rounded-full bg-ink/70" style={{ width: `${pct}%` }} />
    </div>
  );
}

function Delta({ value, base, suffix }: { value: Dec; base: Dec; suffix: string }) {
  const { f, signedEur } = useMrrFormat();
  const rounded = value.toDecimalPlaces(0);
  const percent = base.isZero() ? null : value.div(base).times(100);
  const Icon = rounded.isZero() ? Minus : rounded.gt(0) ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("figure inline-flex items-center gap-1 text-xs font-medium", signClass(value))}>
      <Icon className="size-3.5" aria-hidden strokeWidth={2} />
      {signedEur(value)}
      {percent !== null && (
        <span className="font-normal">
          ({percent.gt(0) ? "+" : ""}
          {f.percent(percent.div(100), 0)})
        </span>
      )}
      <span className="font-sans font-normal text-muted-foreground">{suffix}</span>
    </span>
  );
}

function Kpi({
  label,
  value,
  tone,
  size = "md",
  footer,
  onClick,
  actionLabel,
  children,
}: {
  label: string;
  value: string;
  tone?: Dec;
  size?: "lg" | "md";
  footer?: ReactNode;
  onClick?: () => void;
  actionLabel?: string;
  children?: ReactNode;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] text-muted-foreground">{label}</span>
        {onClick && (
          <span className="flex items-center gap-0.5 text-[11px] text-brand-text opacity-0 transition-opacity group-hover/kpi:opacity-100 group-focus-visible/kpi:opacity-100">
            {actionLabel}
            <ChevronRight className="size-3" aria-hidden />
          </span>
        )}
      </div>
      <span
        className={cn(
          "figure truncate leading-none font-medium tracking-tight text-ink",
          size === "lg" ? "text-[30px]" : "text-[24px]",
          tone && signClass(tone),
        )}
      >
        {value}
      </span>
      {children}
      {footer && <div className="mt-0.5 text-xs text-muted-foreground">{footer}</div>}
    </>
  );
  const className = "glass flex min-w-0 flex-col gap-2 p-4 text-left";
  if (!onClick) return <div className={className}>{body}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label} : ${value}. ${actionLabel ?? ""}`}
      className={cn(
        className,
        "group/kpi cursor-pointer transition-[transform,box-shadow] hover:-translate-y-px hover:shadow-[0_0_0_1px_var(--brand),var(--glass-shadow)] focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      {body}
    </button>
  );
}

const MOVEMENT_ROWS: {
  type: MovementType;
  key: "newMrr" | "reactivation" | "upsell" | "downsell" | "churn";
}[] = [
  { type: "New", key: "newMrr" },
  { type: "Reactivation", key: "reactivation" },
  { type: "Upsell", key: "upsell" },
  { type: "Downsell", key: "downsell" },
  { type: "Churn", key: "churn" },
];

export function Dashboard({
  data,
  computed,
  kpis,
  year,
  years,
  onYearChange,
  onOpenSheet,
  onGoTab,
}: {
  data: VersionData;
  computed: ScenarioComputation;
  kpis: YearKpis;
  year: number;
  years: number[];
  onYearChange: (year: number) => void;
  onOpenSheet: (target: SheetTarget) => void;
  onGoTab: (tab: string) => void;
}) {
  const t = useTranslations("mrr");
  const { f, eur, signedEur } = useMrrFormat();
  const closing = data.closingMonth;
  const closingBridge = computed.monthly.find((m) => m.month === closing);
  const growth = kpis.endMrr.minus(kpis.startMrr);
  const yy = String(year);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-3">
        <Kpi
          size="lg"
          label={t("dashboard.kpi.endMrr", { year: yy })}
          value={eur(kpis.endMrr)}
          onClick={() => onGoTab("lines")}
          actionLabel={t("dashboard.kpi.viewLines")}
          footer={
            closingBridge
              ? t.rich("dashboard.kpi.atClosing", {
                  amount: eur(closingBridge.closing),
                  month: f.month(closing),
                  figure: (chunks) => <span className="figure">{chunks}</span>,
                })
              : undefined
          }
        >
          <Delta value={growth} base={kpis.startMrr} suffix={t("dashboard.kpi.vsOpening", { year: yy })} />
        </Kpi>
        <Kpi
          size="lg"
          label={t("dashboard.kpi.revenue", { year: yy })}
          value={eur(kpis.revenue.total.total)}
          footer={t.rich("dashboard.kpi.revenueSplit", {
            licensing: eur(kpis.revenue.licensing.total),
            services: eur(kpis.revenue.ps.total),
            figure: (chunks) => <span className="figure">{chunks}</span>,
          })}
        >
          <SplitBar split={kpis.revenue.total} />
          <span className="text-xs text-muted-foreground">
            {t.rich("dashboard.kpi.actualForecast", {
              actual: eur(kpis.revenue.total.actual),
              forecast: eur(kpis.revenue.total.forecast),
              figure: (chunks) => <span className="figure">{chunks}</span>,
            })}
          </span>
        </Kpi>
        <Kpi
          size="lg"
          label={t("dashboard.kpi.ps", { year: yy })}
          value={eur(kpis.revenue.ps.total)}
          onClick={() => onGoTab("ps")}
          actionLabel={t("dashboard.kpi.viewServices")}
          footer={t.rich("dashboard.kpi.actualForecast", {
            actual: eur(kpis.revenue.ps.actual),
            forecast: eur(kpis.revenue.ps.forecast),
            figure: (chunks) => <span className="figure">{chunks}</span>,
          })}
        >
          <SplitBar split={kpis.revenue.ps} />
        </Kpi>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {MOVEMENT_ROWS.map((row) => {
          const split = kpis[row.key];
          return (
            <Kpi
              key={row.type}
              label={
                row.type === "New" ? t("dashboard.kpi.newBusiness") : t(`shared.movementTypes.${row.type}`)
              }
              value={signedEur(split.total)}
              tone={split.total}
              onClick={() => onOpenSheet({ type: row.type, month: null })}
              actionLabel={t("dashboard.kpi.viewList")}
              footer={t.rich("dashboard.kpi.actualForecastShort", {
                actual: signedEur(split.actual),
                forecast: signedEur(split.forecast),
                figure: (chunks) => <span className="figure">{chunks}</span>,
              })}
            >
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span
                  className="size-2 rounded-full"
                  style={{ background: MOVEMENT_DOT[row.type] }}
                  aria-hidden
                />
                {f.monthName(1)} – {f.monthName(12)} {yy}
              </span>
              <SplitBar split={split} />
            </Kpi>
          );
        })}
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <MrrLineChart
          months={computed.monthly}
          closingMonth={closing}
          onSelectMonth={(month) => onOpenSheet({ type: "all", month })}
        />
        <MovementsChart
          months={computed.monthly}
          closingMonth={closing}
          onSelect={(month, type) => onOpenSheet({ type: type === "all" ? "all" : type, month })}
        />
      </div>

      <BridgeTable
        data={data}
        kpis={kpis}
        year={year}
        years={years}
        onYearChange={onYearChange}
        onOpenSheet={onOpenSheet}
      />
    </div>
  );
}

function BridgeTable({
  data,
  kpis,
  year,
  years,
  onYearChange,
  onOpenSheet,
}: {
  data: VersionData;
  kpis: YearKpis;
  year: number;
  years: number[];
  onYearChange: (year: number) => void;
  onOpenSheet: (target: SheetTarget) => void;
}) {
  const t = useTranslations("mrr");
  const { f, int } = useMrrFormat();
  const closing = data.closingMonth;
  return (
    <section className="glass p-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">
            {t("dashboard.bridge.title", { year })}
          </h2>
          <p className="text-xs text-muted-foreground">{t("dashboard.bridge.hint")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {years.length > 1 && (
            <div
              role="radiogroup"
              aria-label={t("dashboard.bridge.yearAria")}
              className="inline-flex gap-1 rounded-lg bg-muted p-[3px]"
            >
              {years.map((y) => (
                // biome-ignore lint/a11y/useSemanticElements: contrôle segmenté, boutons radio stylés.
                <button
                  key={y}
                  type="button"
                  role="radio"
                  aria-checked={y === year}
                  onClick={() => onYearChange(y)}
                  className={cn(
                    "figure inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium text-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    y === year && "bg-background text-foreground shadow-sm",
                  )}
                >
                  {y}
                </button>
              ))}
            </div>
          )}
          <span className="inline-flex items-center gap-1">
            <LockKeyhole className="size-3" aria-hidden strokeWidth={1.8} />{" "}
            {t("dashboard.bridge.actualLocked")}
          </span>
          <span className="inline-flex items-center gap-1">
            <Pencil className="size-3" aria-hidden strokeWidth={1.8} /> {t("dashboard.bridge.editable")}
          </span>
        </div>
      </div>
      <div className="overflow-x-auto">
        <Table className="min-w-[860px]">
          <TableHeader>
            <TableRow>
              <TableHead>{t("dashboard.bridge.month")}</TableHead>
              <TableHead className="text-right">{t("shared.opening")}</TableHead>
              {MOVEMENT_ROWS.map((row) => (
                <TableHead key={row.type} className="text-right">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="size-2 rounded-full"
                      style={{ background: MOVEMENT_DOT[row.type] }}
                      aria-hidden
                    />
                    {t(`shared.movementTypes.${row.type}`)}
                  </span>
                </TableHead>
              ))}
              <TableHead className="text-right">{t("shared.closing")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {kpis.months.map((bridge) => {
              const isClosing = bridge.month === closing;
              return (
                <TableRow key={bridge.month} className={cn(isClosing && "bg-brand-tint/40")}>
                  <TableCell className="whitespace-nowrap">
                    <span className="inline-flex items-center gap-2">
                      <span className="font-medium text-ink">{f.month(bridge.month)}</span>
                      {bridge.actual ? (
                        <Badge variant="info">
                          <LockKeyhole aria-hidden /> {t("shared.actual")}
                        </Badge>
                      ) : (
                        <Badge variant="warning">{t("shared.forecast")}</Badge>
                      )}
                      {isClosing && <Badge variant="brand">{t("shared.closing")}</Badge>}
                    </span>
                  </TableCell>
                  <TableCell className="figure text-right text-muted-foreground">
                    {int(bridge.opening)}
                  </TableCell>
                  {MOVEMENT_ROWS.map((row) => (
                    <MovementCell
                      key={row.type}
                      value={bridge[row.key]}
                      type={row.type}
                      month={bridge.month}
                      actual={bridge.actual}
                      onOpen={onOpenSheet}
                    />
                  ))}
                  <TableCell className="figure text-right font-medium text-ink">
                    {int(bridge.closing)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow>
              <TableCell className="font-medium text-ink">{t("dashboard.bridge.total", { year })}</TableCell>
              <TableCell className="figure text-right text-muted-foreground">{int(kpis.startMrr)}</TableCell>
              {MOVEMENT_ROWS.map((row) => (
                <TableCell key={row.type} className={cn("figure text-right", signClass(kpis[row.key].total))}>
                  {kpis[row.key].total.toDecimalPlaces(0).eq(ZERO) ? "—" : int(kpis[row.key].total)}
                </TableCell>
              ))}
              <TableCell className="figure text-right font-medium text-ink">{int(kpis.endMrr)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </section>
  );
}

function MovementCell({
  value,
  type,
  month,
  actual,
  onOpen,
}: {
  value: Dec;
  type: MovementType;
  month: IsoMonth;
  actual: boolean;
  onOpen: (target: SheetTarget) => void;
}) {
  const t = useTranslations("mrr");
  const { f, int } = useMrrFormat();
  const typeLabel = t(`shared.movementTypes.${type}`);
  const monthLabel = f.month(month);
  const zero = value.toDecimalPlaces(0).eq(ZERO);
  const text = zero ? "—" : int(value);
  if (actual) {
    // Mois réel : lecture seule, mais le détail du mouvement (par code et sous-catégorie) reste consultable.
    if (zero) return <TableCell className="figure text-right text-muted-foreground/60">{text}</TableCell>;
    return (
      <TableCell className="p-0 text-right">
        <button
          type="button"
          onClick={() => onOpen({ type, month })}
          title={t("dashboard.cell.viewActual", { type: typeLabel, month: monthLabel })}
          aria-label={t("dashboard.cell.viewAria", { type: typeLabel, month: monthLabel, value: text })}
          className={cn(
            "figure inline-flex h-full min-h-9 w-full items-center justify-end px-2 py-2 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
            signClass(value),
          )}
        >
          {text}
        </button>
      </TableCell>
    );
  }
  return (
    <TableCell className="p-0 text-right">
      <button
        type="button"
        onClick={() => onOpen({ type, month })}
        title={t("dashboard.cell.edit", { type: typeLabel, month: monthLabel })}
        aria-label={t("dashboard.cell.editAria", { type: typeLabel, month: monthLabel, value: text })}
        className={cn(
          "group/cell figure inline-flex h-full min-h-9 w-full items-center justify-end gap-1.5 px-2 py-2 transition-colors hover:bg-brand-tint focus-visible:bg-brand-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
          zero ? "text-muted-foreground" : signClass(value),
        )}
      >
        <Pencil
          className="size-3 text-brand-text opacity-0 transition-opacity group-hover/cell:opacity-100 group-focus-visible/cell:opacity-100"
          aria-hidden
          strokeWidth={1.8}
        />
        {text}
      </button>
    </TableCell>
  );
}
