"use client";

import { ArrowRight, ChevronDown, ChevronRight, Plus, Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addMonths, type IsoMonth } from "@/lib/core/dates";
import { type Dec, ZERO } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import { buildClientPivot } from "../engine/client-pivot";
import { type EditRequest, planEdit, previewImpact } from "../engine/edit";
import type { MrrLine, Scenario, VersionData } from "../engine/model";
import type { ScenarioComputation } from "../engine/scenario";
import { FREQUENCIES } from "../engine/schema";
import { LockedMark, ProjectText, signClass } from "./format";
import { CURRENT_SCOPE, ScenarioScope, type ScopeChoice, scopeTargets } from "./scenario-scope";
import { useAmounts } from "./use-amounts";

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

/**
 * Lignes MRR (client × projet × produit) d'un scénario, par mois de l'exercice. Cliquer un mois de
 * prévision change le niveau de MRR de la ligne ; « Modifier » ouvre les attributs (nom du projet,
 * fréquence, TVA, début de facturation) ; l'identité d'une ligne portant des mois réels est verrouillée.
 */
export function LinesView({
  data,
  scenario,
  lines,
  computed,
  year,
  editable,
  busy,
  onAdd,
  onSave,
}: {
  data: VersionData;
  scenario: Scenario;
  lines: MrrLine[];
  computed: ScenarioComputation;
  year: number;
  editable: boolean;
  busy: boolean;
  onAdd: () => void;
  onSave: (request: EditRequest, targetIds?: string[]) => Promise<boolean>;
}) {
  const t = useTranslations("mrr.lines");
  const { f, int, signedEur, shortMonth } = useAmounts();
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<{ line: MrrLine; month: IsoMonth } | null>(null);
  const [attrs, setAttrs] = useState<MrrLine | null>(null);
  const [expandedClients, setExpandedClients] = useState<Set<string>>(() => new Set());
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());
  const [expandedProducts, setExpandedProducts] = useState<Set<string>>(() => new Set());
  const months = computed.months.filter((m) => m.startsWith(`${year}-`));
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? lines.filter((l) =>
        `${l.client} ${l.projectCode} ${l.projectName ?? ""} ${l.product}`.toLowerCase().includes(needle),
      )
    : lines;
  const pivot = buildClientPivot(shown, computed, year);
  const toggle = (
    setter: (value: Set<string> | ((previous: Set<string>) => Set<string>)) => void,
    key: string,
  ) =>
    setter((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <section className="glass p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("title", { year })}</h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              aria-label={t("searchLabel")}
              placeholder={t("searchPlaceholder")}
              className="w-64 pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Button variant="outline" onClick={onAdd} disabled={!editable || busy}>
            <Plus aria-hidden /> {t("add")}
          </Button>
        </div>
      </div>
      <div className="max-h-[70vh] overflow-auto rounded-lg border">
        <Table className="min-w-[1120px]">
          <TableHeader className="sticky top-0 z-10 bg-popover">
            <TableRow>
              <TableHead className="sticky left-0 z-20 min-w-64 bg-popover">{t("colIdentity")}</TableHead>
              <TableHead className="text-right">{t("upsellTotal", { year })}</TableHead>
              <TableHead className="text-right">{t("downsellTotal", { year })}</TableHead>
              {months.map((m) => (
                <TableHead key={m} className="text-right">
                  <span className="block">{shortMonth(m)}</span>
                  {m <= data.closingMonth && <LockedMark />}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {pivot.map((client) => (
              <Fragment key={client.key}>
                <PivotSummaryRow
                  label={<span className="font-semibold text-ink">{client.client}</span>}
                  values={client.values}
                  upsell={client.upsell}
                  downsell={client.downsell}
                  months={months}
                  int={int}
                  signedEur={signedEur}
                  depth={0}
                  expanded={expandedClients.has(client.key)}
                  onToggle={() => toggle(setExpandedClients, client.key)}
                />
                {expandedClients.has(client.key) &&
                  client.projects.map((project) => (
                    <Fragment key={project.key}>
                      <PivotSummaryRow
                        label={<ProjectText code={project.projectCode} name={project.projectName} />}
                        values={project.values}
                        upsell={project.upsell}
                        downsell={project.downsell}
                        months={months}
                        int={int}
                        signedEur={signedEur}
                        depth={1}
                        expanded={expandedProjects.has(project.key)}
                        onToggle={() => toggle(setExpandedProjects, project.key)}
                      />
                      {expandedProjects.has(project.key) &&
                        project.products.map((product) => (
                          <Fragment key={product.key}>
                            <PivotSummaryRow
                              label={product.product}
                              values={product.values}
                              upsell={product.upsell}
                              downsell={product.downsell}
                              months={months}
                              int={int}
                              signedEur={signedEur}
                              depth={2}
                              expanded={expandedProducts.has(product.key)}
                              onToggle={() => toggle(setExpandedProducts, product.key)}
                            />
                            {expandedProducts.has(product.key) &&
                              product.lines.map((line) => (
                                <LineDetailRow
                                  key={line.id}
                                  line={line}
                                  months={months}
                                  closingMonth={data.closingMonth}
                                  editable={editable}
                                  busy={busy}
                                  onEditLine={() => setAttrs(line)}
                                  onEditMonth={(month) => setLevel({ line, month })}
                                  formatMonth={f.month}
                                  formatInteger={int}
                                  editLineLabel={t("editLine")}
                                  editMonthLabel={(month) => t("editMonth", { month })}
                                  frequencyLabel={(frequency) => t(`frequency.${frequency}`)}
                                />
                              ))}
                          </Fragment>
                        ))}
                    </Fragment>
                  ))}
              </Fragment>
            ))}
            {pivot.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={months.length + 3}
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {lines.length === 0 ? t("emptyScenario") : t("emptySearch")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {level && (
        <LevelDialog
          data={data}
          scenario={scenario}
          lines={lines}
          computed={computed}
          target={level}
          busy={busy}
          onClose={() => setLevel(null)}
          onSave={onSave}
        />
      )}
      {attrs && (
        <AttributesDialog
          scenario={scenario}
          line={attrs}
          data={data}
          busy={busy}
          onClose={() => setAttrs(null)}
          onSave={onSave}
        />
      )}
    </section>
  );
}

function PivotSummaryRow({
  label,
  values,
  upsell,
  downsell,
  months,
  int,
  signedEur,
  depth,
  expanded,
  onToggle,
}: {
  label: ReactNode;
  values: Map<IsoMonth, Dec>;
  upsell: Dec;
  downsell: Dec;
  months: IsoMonth[];
  int: (value: string | number | { toString(): string } | null | undefined) => string;
  signedEur: (value: string | number | { toString(): string } | null | undefined) => string;
  depth: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <TableRow className={depth === 0 ? "bg-brand-tint/40" : "bg-muted/30"}>
      <TableCell className="sticky left-0 z-10 min-w-64 bg-inherit">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          style={{ paddingLeft: `${depth * 1.25}rem` }}
          className="flex min-h-9 w-full items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {expanded ? (
            <ChevronDown className="size-4 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="size-4 shrink-0" aria-hidden />
          )}
          <span className="truncate">{label}</span>
        </button>
      </TableCell>
      <TableCell className={cn("figure text-right", signClass(upsell))}>{signedEur(upsell)}</TableCell>
      <TableCell className={cn("figure text-right", signClass(downsell))}>{signedEur(downsell)}</TableCell>
      {months.map((month) => {
        const amount = values.get(month) ?? ZERO;
        return (
          <TableCell key={month} className="figure text-right text-muted-foreground">
            {amount.isZero() ? "—" : int(amount)}
          </TableCell>
        );
      })}
    </TableRow>
  );
}

function LineDetailRow({
  line,
  months,
  closingMonth,
  editable,
  busy,
  onEditLine,
  onEditMonth,
  formatMonth,
  formatInteger,
  editLineLabel,
  editMonthLabel,
  frequencyLabel,
}: {
  line: MrrLine;
  months: IsoMonth[];
  closingMonth: IsoMonth;
  editable: boolean;
  busy: boolean;
  onEditLine: () => void;
  onEditMonth: (month: IsoMonth) => void;
  formatMonth: (month: IsoMonth) => string;
  formatInteger: (value: string) => string;
  editLineLabel: string;
  editMonthLabel: (month: IsoMonth) => string;
  frequencyLabel: (frequency: MrrLine["frequency"]) => string;
}) {
  return (
    <TableRow>
      <TableCell className="sticky left-0 z-10 min-w-64 bg-popover/95">
        <div className="truncate font-medium text-ink">{line.product}</div>
        <div className="truncate text-xs text-muted-foreground">
          <ProjectText code={line.projectCode} name={line.projectName} /> · {line.client} ·{" "}
          {frequencyLabel(line.frequency)}
        </div>
        <button
          type="button"
          disabled={!editable || busy}
          className="text-xs text-brand-text underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline"
          onClick={onEditLine}
        >
          {editLineLabel}
        </button>
      </TableCell>
      <TableCell className="text-right text-muted-foreground">—</TableCell>
      <TableCell className="text-right text-muted-foreground">—</TableCell>
      {months.map((month) => {
        const value = line.values[month] ?? "0";
        const text = value === "0" ? "—" : formatInteger(value);
        return (
          <TableCell key={month} className="p-0 text-right">
            {month <= closingMonth || !editable ? (
              <span className="figure block px-2 py-2 text-muted-foreground">{text}</span>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => onEditMonth(month)}
                title={editMonthLabel(formatMonth(month))}
                className="figure block w-full px-2 py-2 text-right transition-colors hover:bg-brand-tint focus-visible:bg-brand-tint focus-visible:outline-none"
              >
                {text}
              </button>
            )}
          </TableCell>
        );
      })}
    </TableRow>
  );
}

function LevelDialog({
  data,
  scenario,
  lines,
  computed,
  target,
  busy,
  onClose,
  onSave,
}: {
  data: VersionData;
  scenario: Scenario;
  lines: MrrLine[];
  computed: ScenarioComputation;
  target: { line: MrrLine; month: IsoMonth };
  busy: boolean;
  onClose: () => void;
  onSave: (request: EditRequest, targetIds?: string[]) => Promise<boolean>;
}) {
  const t = useTranslations("mrr.lines.level");
  const lang = useLocale() === "en" ? "en" : "fr";
  const { f, int, eur, signedEur } = useAmounts();
  const current = target.line.values[target.month] ?? "0";
  const [amount, setAmount] = useState(current === "0" ? "" : current.replace(/\.00$/, ""));
  const [scope, setScope] = useState<"future" | "month" | "period">("future");
  const [endMonth, setEndMonth] = useState(data.horizon.end);
  const [where, setWhere] = useState<ScopeChoice>(CURRENT_SCOPE);
  const targetIds = scopeTargets(where, scenario.id, data.scenarios);
  const forecast: IsoMonth[] = [];
  for (let m = addMonths(data.closingMonth, 1); m <= data.horizon.end; m = addMonths(m, 1)) forecast.push(m);
  const request = useMemo<EditRequest>(
    () => ({
      kind: "level",
      lineId: target.line.id,
      month: target.month,
      value: amount.trim() === "" ? "0" : amount.trim(),
      scope,
      endMonth: scope === "period" ? endMonth : null,
    }),
    [target.line.id, target.month, amount, scope, endMonth],
  );
  const outcome = useMemo(() => {
    if (request.kind !== "level" || !/^\d+(\.\d{1,2})?$/.test(request.value))
      return { error: t("invalidAmount"), impact: null };
    try {
      const plan = planEdit(
        { lines, scenarioId: scenario.id, horizon: data.horizon, closingMonth: data.closingMonth, lang },
        request,
      );
      return {
        error: "",
        impact: previewImpact(
          computed.monthly,
          lines,
          plan.afterLines,
          plan.changedLineIds,
          data.horizon,
          data.closingMonth,
        ),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : t("incomplete"), impact: null };
    }
  }, [request, lines, scenario.id, data.horizon, data.closingMonth, computed.monthly, lang, t]);
  const first = outcome.impact?.yearEnds[0];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">
            {t("title", { month: f.month(target.month, true) })}
          </DialogTitle>
          <DialogDescription>
            {target.line.client} ·{" "}
            <ProjectText code={target.line.projectCode} name={target.line.projectName} /> ·{" "}
            {target.line.product}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <label htmlFor="mrr-level-amount" className="text-sm font-medium text-ink">
            {t("newMrr")}
          </label>
          <div className="relative">
            <Input
              id="mrr-level-amount"
              inputMode="decimal"
              className="figure pr-8 text-right"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
              placeholder={int(current)}
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
              €
            </span>
          </div>
          <span className="figure block text-xs font-normal text-muted-foreground">
            {t("current", { amount: eur(current) })}
          </span>
        </div>
        <label className="block space-y-1 text-sm font-medium text-ink">
          {t("scopeLabel")}
          <select className={field} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="future">{t("scopeFuture")}</option>
            <option value="month">{t("scopeMonth")}</option>
            <option value="period">{t("scopePeriod")}</option>
          </select>
        </label>
        {scope === "period" && (
          <label className="block space-y-1 text-sm font-medium text-ink">
            {t("lastMonth")}
            <select className={field} value={endMonth} onChange={(e) => setEndMonth(e.target.value)}>
              {forecast
                .filter((m) => m >= target.month)
                .map((m) => (
                  <option key={m} value={m}>
                    {f.month(m, true)}
                  </option>
                ))}
            </select>
          </label>
        )}
        <ScenarioScope
          scenarios={data.scenarios}
          currentId={scenario.id}
          value={where}
          onChange={setWhere}
          disabled={busy}
        />
        <div aria-live="polite" className="rounded-lg bg-muted/60 p-3 text-sm">
          {outcome.error ? (
            <p className="text-destructive">{outcome.error}</p>
          ) : first ? (
            <p className="figure flex flex-wrap items-center gap-1.5">
              <span className="font-sans text-muted-foreground">{t("yearEnd", { year: first.year })}</span>{" "}
              {eur(first.before)}
              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
              <span className="font-medium">{eur(first.after)}</span>
              <span className={cn("text-xs", signClass(first.after.minus(first.before)))}>
                ({signedEur(first.after.minus(first.before))})
              </span>
            </p>
          ) : (
            <p className="text-muted-foreground">{t("noEffect")}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button
            disabled={busy || outcome.error !== ""}
            onClick={async () => {
              if (await onSave(request, targetIds)) onClose();
            }}
          >
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AttributesDialog({
  scenario,
  line,
  data,
  busy,
  onClose,
  onSave,
}: {
  scenario: Scenario;
  line: MrrLine;
  data: VersionData;
  busy: boolean;
  onClose: () => void;
  onSave: (request: EditRequest, targetIds?: string[]) => Promise<boolean>;
}) {
  const t = useTranslations("mrr.lines");
  const hasActuals = Object.keys(line.values).some((m) => m <= data.closingMonth);
  const [draft, setDraft] = useState({
    client: line.client,
    projectCode: line.projectCode,
    projectName: line.projectName ?? "",
    product: line.product,
    frequency: line.frequency,
    vatPercent: line.vatPercent,
    startDate: line.startDate ?? "",
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [where, setWhere] = useState<ScopeChoice>(CURRENT_SCOPE);
  const targetIds = scopeTargets(where, scenario.id, data.scenarios);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">{t("attr.title")}</DialogTitle>
          <DialogDescription>
            {hasActuals ? t("attr.lockedDescription") : t("attr.journalDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ["client", true],
              ["projectCode", true],
              ["projectName", false],
              ["product", true],
            ] as const
          ).map(([key, identity]) => (
            <div key={key} className="space-y-1">
              <label htmlFor={`mrr-attr-${key}`} className="text-xs font-medium text-ink-2">
                {t(`attr.${key}`)}
              </label>
              <Input
                id={`mrr-attr-${key}`}
                value={draft[key]}
                disabled={identity && hasActuals}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </div>
          ))}
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("attr.frequency")}
            <select
              className={field}
              value={draft.frequency}
              onChange={(e) => setDraft({ ...draft, frequency: e.target.value as typeof draft.frequency })}
            >
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {t(`frequency.${f}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            {t("attr.vat")}
            <select
              className={field}
              value={draft.vatPercent ?? ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  vatPercent: e.target.value === "" ? null : (e.target.value as "0" | "20"),
                })
              }
            >
              <option value="">{t("attr.vatUnknown")}</option>
              <option value="0">{t("attr.vatValue", { value: 0 })}</option>
              <option value="20">{t("attr.vatValue", { value: 20 })}</option>
            </select>
          </label>
          <div className="col-span-2 space-y-1">
            <label htmlFor="mrr-attr-start" className="text-xs font-medium text-ink-2">
              {t("attr.startDate")}
            </label>
            <Input
              id="mrr-attr-start"
              type="date"
              value={draft.startDate}
              onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
            />
          </div>
        </div>
        <ScenarioScope
          scenarios={data.scenarios}
          currentId={scenario.id}
          value={where}
          onChange={setWhere}
          disabled={busy}
        />
        <DialogFooter className="sm:justify-between">
          {!hasActuals ? (
            confirmDelete ? (
              <Button
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  if (await onSave({ kind: "delete-line", lineId: line.id }, targetIds)) onClose();
                }}
              >
                {t("attr.confirmDelete")}
              </Button>
            ) : (
              <Button variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                {t("attr.delete")}
              </Button>
            )
          ) : (
            <span />
          )}
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              {t("level.cancel")}
            </Button>
            <Button
              disabled={busy || !draft.client.trim() || !draft.projectCode.trim() || !draft.product.trim()}
              onClick={async () => {
                const ok = await onSave(
                  {
                    kind: "attributes",
                    lineId: line.id,
                    update: {
                      client: draft.client,
                      projectCode: draft.projectCode,
                      projectName: draft.projectName.trim() || null,
                      product: draft.product,
                      frequency: draft.frequency,
                      vatPercent: draft.vatPercent,
                      startDate: draft.startDate || null,
                    },
                  },
                  targetIds,
                );
                if (ok) onClose();
              }}
            >
              {t("level.save")}
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
