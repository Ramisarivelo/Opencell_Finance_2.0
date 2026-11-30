"use client";

import { ArrowRight, ChevronRight, Plus, Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, type ReactNode, useMemo, useRef, useState } from "react";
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
import { type Dec, dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { cn } from "@/lib/utils";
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
  const { f, int, shortMonth } = useAmounts();
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<{ line: MrrLine; month: IsoMonth } | null>(null);
  const [attrs, setAttrs] = useState<MrrLine | null>(null);
  const months = useMemo(
    () => computed.months.filter((m) => m.startsWith(`${year}-`)),
    [computed.months, year],
  );
  const needle = query.trim().toLowerCase();
  // Une ligne sans MRR sur l'exercice affiché (arrêtée avant, ou pas encore démarrée) encombre la
  // lecture : masquée par défaut, ainsi que les projets et clients qui ne contiennent qu'elle.
  const [showEmpty, setShowEmpty] = useState(false);
  // Lignes présentes à la première ouverture de chaque scénario : une ligne ajoutée depuis reste visible
  // même sans MRR sur l'exercice (ex. démarrage l'an prochain), sinon l'ajout semblerait avoir échoué.
  const initialIds = useRef(new Map<string, Set<string>>());
  if (!initialIds.current.has(scenario.id)) {
    initialIds.current.set(scenario.id, new Set(lines.map((l) => l.id)));
  }
  const known = initialIds.current.get(scenario.id) as Set<string>;
  const yearLines = useMemo(
    () => lines.filter((l) => !known.has(l.id) || months.some((m) => !dec(l.values[m]).isZero())),
    [lines, months, known],
  );
  const hiddenCount = lines.length - yearLines.length;
  const visible = showEmpty ? lines : yearLines;
  const shown = needle
    ? visible.filter((l) =>
        `${l.client} ${l.projectCode} ${l.projectName ?? ""} ${l.product}`.toLowerCase().includes(needle),
      )
    : visible;
  const groups = useMemo(() => groupLines(shown, months), [shown, months]);
  // Dépliage façon TCD : clients repliés par défaut, tout déplié pendant une recherche.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const isOpen = (key: string) => needle !== "" || open.has(key);
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const expandTo = (depth: 0 | 1 | 2) =>
    setOpen(
      new Set(
        depth === 0
          ? []
          : groups.flatMap((c) => (depth === 1 ? [c.key] : [c.key, ...c.projects.map((p) => p.key)])),
      ),
    );
  const amount = (value: Dec) => (value.toDecimalPlaces(0).eq(ZERO) ? "—" : int(value));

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
          <fieldset className="m-0 flex min-w-0 rounded-md border p-0" aria-label={t("group.label")}>
            {(["clients", "projects", "products"] as const).map((level, depth) => (
              <Button
                key={level}
                variant="ghost"
                size="sm"
                className="rounded-none first:rounded-l-md last:rounded-r-md"
                onClick={() => expandTo(depth as 0 | 1 | 2)}
              >
                {t(`group.${level}`)}
              </Button>
            ))}
          </fieldset>
          {hiddenCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={showEmpty}
              onClick={() => setShowEmpty((v) => !v)}
              className="text-muted-foreground"
            >
              {showEmpty ? t("hideEmpty") : t("showEmpty", { count: hiddenCount, year })}
            </Button>
          )}
          <Button variant="outline" onClick={onAdd} disabled={!editable || busy}>
            <Plus aria-hidden /> {t("add")}
          </Button>
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border border-[var(--table-line)]">
        {/* Douze mois dans la largeur : colonnes fixes, chiffres 11,5 px, marges réduites. */}
        <Table maxHeight="70vh" className="table-fixed [&_.figure]:text-[11.5px] [&_td]:px-1.5 [&_th]:px-1.5">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[22%]">{t("colIdentity")}</TableHead>
              {months.map((m) => (
                <TableHead key={m} className="text-right">
                  <span className="block">{shortMonth(m)}</span>
                  {m <= data.closingMonth && <LockedMark />}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((c) => (
              <Fragment key={c.key}>
                <TableRow className="bg-muted/50">
                  <TableCell className="p-0">
                    <GroupToggle
                      open={isOpen(c.key)}
                      onToggle={() => toggle(c.key)}
                      label={c.client}
                      meta={t("group.count", { count: c.count })}
                      className="font-semibold text-ink"
                    />
                  </TableCell>
                  {months.map((m) => (
                    <TableCell key={m} className="figure text-right font-semibold text-ink">
                      {amount(c.totals[m])}
                    </TableCell>
                  ))}
                </TableRow>
                {isOpen(c.key) &&
                  c.projects.map((p) => (
                    <Fragment key={p.key}>
                      <TableRow className="bg-muted/20">
                        <TableCell className="p-0 pl-4">
                          <GroupToggle
                            open={isOpen(p.key)}
                            onToggle={() => toggle(p.key)}
                            label={<ProjectText code={p.code} name={p.name} nameClassName="text-xs" />}
                            meta={t("group.count", { count: p.lines.length })}
                            className="font-medium text-ink-2"
                          />
                        </TableCell>
                        {months.map((m) => (
                          <TableCell key={m} className="figure text-right text-ink-2">
                            {amount(p.totals[m])}
                          </TableCell>
                        ))}
                      </TableRow>
                      {isOpen(p.key) &&
                        p.lines.map((l) => (
                          <TableRow key={l.id}>
                            <TableCell className="pl-9">
                              <div className="truncate text-sm text-ink" title={l.product}>
                                {l.product} ·{" "}
                                <span className="text-xs text-muted-foreground">
                                  {t(`frequency.${l.frequency}`)}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={!editable || busy}
                                className="text-xs text-brand-text underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline"
                                onClick={() => setAttrs(l)}
                              >
                                {t("editLine")}
                              </button>
                            </TableCell>
                            {months.map((m) => {
                              const value = l.values[m] ?? "0";
                              const text = value === "0" ? "—" : int(value);
                              return (
                                <TableCell key={m} className="p-0 text-right">
                                  {m <= data.closingMonth || !editable ? (
                                    <span className="figure block px-1.5 py-2 text-muted-foreground">
                                      {text}
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setLevel({ line: l, month: m })}
                                      title={t("editMonth", { month: f.month(m) })}
                                      className="figure block w-full px-1.5 py-2 text-right transition-colors hover:bg-brand-tint focus-visible:bg-brand-tint focus-visible:outline-none"
                                    >
                                      {text}
                                    </button>
                                  )}
                                </TableCell>
                              );
                            })}
                          </TableRow>
                        ))}
                    </Fragment>
                  ))}
              </Fragment>
            ))}
            {shown.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={months.length + 1}
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {lines.length === 0
                    ? t("emptyScenario")
                    : visible.length === 0
                      ? t("emptyYear", { year })
                      : t("emptySearch")}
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

type ProjectGroup = { key: string; code: string; name: string | null; lines: MrrLine[]; totals: Totals };
type ClientGroup = { key: string; client: string; count: number; projects: ProjectGroup[]; totals: Totals };
type Totals = Record<IsoMonth, Dec>;

/** Arbre Client → Projet → lignes (produits), avec sous-totaux mensuels ; clients par ordre alphabétique. */
function groupLines(lines: MrrLine[], months: IsoMonth[]): ClientGroup[] {
  const empty = (): Totals => Object.fromEntries(months.map((m) => [m, ZERO]));
  const add = (totals: Totals, line: MrrLine) => {
    for (const m of months) totals[m] = totals[m].plus(line.values[m] ?? "0");
  };
  const clients = new Map<string, ClientGroup & { byCode: Map<string, ProjectGroup> }>();
  for (const line of lines) {
    const clientKey = norm(line.client) || line.client.trim();
    let client = clients.get(clientKey);
    if (!client) {
      client = {
        key: `c:${clientKey}`,
        client: line.client.trim(),
        count: 0,
        projects: [],
        totals: empty(),
        byCode: new Map(),
      };
      clients.set(clientKey, client);
    }
    const codeKey = norm(line.projectCode) || line.projectCode.trim();
    let project = client.byCode.get(codeKey);
    if (!project) {
      project = {
        key: `${client.key}|p:${codeKey}`,
        code: line.projectCode,
        name: line.projectName ?? null,
        lines: [],
        totals: empty(),
      };
      client.byCode.set(codeKey, project);
      client.projects.push(project);
    }
    project.lines.push(line);
    client.count += 1;
    add(project.totals, line);
    add(client.totals, line);
  }
  return [...clients.values()]
    .map(({ byCode: _, ...group }) => ({
      ...group,
      projects: group.projects.sort((a, b) => a.code.localeCompare(b.code)),
    }))
    .sort((a, b) => a.client.localeCompare(b.client));
}

function GroupToggle({
  open,
  onToggle,
  label,
  meta,
  className,
}: {
  open: boolean;
  onToggle: () => void;
  label: ReactNode;
  meta: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "flex w-full items-center gap-1.5 px-2 py-2 text-left text-sm hover:text-brand-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <ChevronRight
        className={cn("size-4 shrink-0 transition-transform", open && "rotate-90")}
        strokeWidth={1.8}
        aria-hidden
      />
      <span className="min-w-0 truncate">{label}</span>
      <span className="ml-auto shrink-0 pl-2 text-xs font-normal text-muted-foreground">{meta}</span>
    </button>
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
