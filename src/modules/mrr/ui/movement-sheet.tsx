"use client";

import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  History,
  LockKeyhole,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { addMonths, type IsoMonth, monthRange } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import { D, ZERO } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import { type EditRequest, type ImpactRow, type NewLineDraft, planEdit, previewImpact } from "../engine/edit";
import type { MrrLine, Scenario, VersionData } from "../engine/model";
import type { ScenarioComputation } from "../engine/scenario";
import {
  FREQUENCIES,
  FREQUENCY_LABELS,
  MOVEMENT_TYPES,
  type MovementType,
  movementSign,
} from "../engine/schema";
import { type CatalogItem, mrrMovementHistory } from "../server/actions";
import type { MovementHistoryEntry } from "../server/repository";
import { MOVEMENT_DOT } from "./charts";
import { eur, int, LockedMark, ProjectText, signClass, signedEur } from "./format";
import { catalogKeyOf, LinePicker, type PickerOption, type PickerValue } from "./line-picker";

/**
 * Éditeur de mouvements (panneau latéral) : liste des mouvements d'un type et d'un mois (ou de
 * toute l'année), ajout / modification / suppression avec confirmation, impact en direct sur le
 * pont, historique par mouvement. Les mois réels (≤ clôture) sont en lecture seule.
 */

export type SheetTarget = { type: MovementType | "all"; month: IsoMonth | null };

const TYPE_HELP: Record<MovementType, string> = {
  New: "Code projet créé dans l'année : toute variation de son MRR durant l'année civile de première activation est un New (règle DAX).",
  Reactivation: "Reprise d'un code projet à 0 le mois précédent, après son année de création.",
  Upsell: "Augmentation du MRR d'un code projet déjà actif.",
  Downsell: "Baisse du MRR d'un code projet qui reste actif.",
  Churn: "Arrêt complet : le MRR du code projet retombe à zéro.",
};

const SCOPE_OPTIONS = [
  {
    value: "future",
    label: "À partir de ce mois, jusqu'à la fin de l'horizon",
    hint: "Recommandé : le MRR reste à ce niveau.",
  },
  { value: "month", label: "Ce mois uniquement", hint: "Le mois suivant revient au niveau précédent." },
  { value: "period", label: "Sur une période", hint: "Jusqu'au mois choisi (inclus)." },
] as const;

type Form = {
  mode: "add" | "modify";
  type: MovementType;
  /** Signe de la saisie : +1 / −1 (modification : signe du mouvement existant). */
  sign: 1 | -1;
  picked: PickerValue;
  draft: NewLineDraft;
  month: IsoMonth;
  /** Modification : mois d'origine du mouvement (différent de `month` = décalage). */
  origMonth: IsoMonth;
  amount: string;
  scope: "future" | "month" | "period";
  endMonth: IsoMonth;
};

const emptyDraft: NewLineDraft = {
  client: "",
  projectCode: "",
  projectName: "",
  product: "",
  frequency: "Monthly",
  vatPercent: null,
};

/** MRR de la ligne au mois précédent (0 si absent). */
function prevMrrOf(line: MrrLine, month: IsoMonth): string {
  return line.values[addMonths(month, -1)] ?? "0";
}

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

function Segmented<T extends string>({
  value,
  onChange,
  items,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  items: { value: T; label: string; dot?: string }[];
  label: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex flex-wrap gap-1 rounded-lg bg-muted p-[3px]"
    >
      {items.map((item) => (
        // biome-ignore lint/a11y/useSemanticElements: contrôle segmenté, boutons radio stylés.
        <button
          key={item.value}
          type="button"
          role="radio"
          aria-checked={value === item.value}
          onClick={() => onChange(item.value)}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
            value === item.value && "bg-background text-foreground shadow-sm",
          )}
        >
          {item.dot && <span className="size-2 rounded-full" style={{ background: item.dot }} aria-hidden />}
          {item.label}
        </button>
      ))}
    </div>
  );
}

const SHIFT_METRICS = [
  ["newMrr", "New"],
  ["reactivation", "Reactivation"],
  ["upsell", "Upsell"],
  ["downsell", "Downsell"],
  ["churn", "Churn"],
  ["closing", "MRR de clôture"],
] as const;

/** Avant / après du pont pour les deux mois d'un décalage (origine puis arrivée). */
function ShiftImpact({
  months,
  rows,
}: {
  months: [IsoMonth, IsoMonth];
  rows: [ImpactRow | undefined, ImpactRow | undefined];
  closing: IsoMonth;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {months.map((month, index) => {
        const row = rows[index];
        const changed = row ? SHIFT_METRICS.filter(([key]) => !row.after[key].eq(row.before[key])) : [];
        return (
          <div key={month} className="rounded-md bg-muted/50 px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-ink">{frMonth(month, true)}</span>
              <span className="text-[11px] text-muted-foreground">{index === 0 ? "départ" : "arrivée"}</span>
            </div>
            {changed.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">Pont inchangé.</p>
            ) : (
              <ul className="mt-1 space-y-0.5">
                {changed.map(([key, label]) => (
                  <li key={key} className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="figure flex items-center gap-1">
                      {eur(row?.before[key] ?? 0)}
                      <ArrowRight className="size-3 text-muted-foreground" aria-hidden />
                      <span className="font-medium text-ink">{eur(row?.after[key] ?? 0)}</span>
                    </span>
                  </li>
                ))}
                {row && row.after.closing.eq(row.before.closing) && (
                  <li className="text-xs text-muted-foreground">MRR de clôture inchangé.</li>
                )}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

function verbOf(entry: MovementHistoryEntry): {
  label: string;
  tone: "success" | "info" | "danger" | "warning";
} {
  if (entry.kind === "mrr.undo") return { label: "Annulation", tone: "warning" };
  const meta = entry.meta;
  if (meta?.kind === "movement") {
    if (meta.action === "shift") return { label: "Décalage", tone: "warning" };
    if (meta.action === "add") return { label: "Ajout", tone: "success" };
    if (meta.action === "cancel") return { label: "Suppression", tone: "danger" };
    return { label: "Modification", tone: "info" };
  }
  if (meta?.kind === "level") return { label: "Niveau de MRR", tone: "info" };
  return { label: "Modification", tone: "info" };
}

function HistoryTimeline({
  entries,
  loading,
  error,
}: {
  entries: MovementHistoryEntry[] | null;
  loading: boolean;
  error: string;
}) {
  if (loading)
    return <p className="py-6 text-center text-sm text-muted-foreground">Chargement de l'historique…</p>;
  if (error) return <p className="py-6 text-center text-sm text-destructive">{error}</p>;
  if (!entries?.length)
    return (
      <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
        <History className="mx-auto mb-2 size-5" aria-hidden strokeWidth={1.8} />
        Aucune modification enregistrée pour ce mouvement. Les mouvements issus des factures ou de l'import
        n'ont pas d'historique de saisie.
      </div>
    );
  return (
    <ol className="relative ml-2 space-y-4 border-l pl-5">
      {entries.map((entry) => {
        const verb = verbOf(entry);
        const meta = entry.meta;
        return (
          <li key={entry.id} className="relative">
            <span
              className="absolute top-1.5 -left-[26px] size-2.5 rounded-full bg-brand ring-4 ring-background"
              aria-hidden
            />
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={verb.tone}>{verb.label}</Badge>
              {meta?.type && <Badge variant="outline">{meta.type}</Badge>}
              {entry.versionNumber !== null && <Badge variant="secondary">v{entry.versionNumber}</Badge>}
              <time className="text-xs text-muted-foreground" dateTime={entry.at}>
                {new Date(entry.at).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" })}
              </time>
            </div>
            <p className="mt-1 text-sm text-ink">{entry.actor}</p>
            {meta?.action === "shift" && meta.month && meta.toMonth ? (
              <p className="figure mt-0.5 flex flex-wrap items-center gap-1.5 text-sm">
                <span className="text-muted-foreground">
                  {frMonth(entry.kind === "mrr.undo" ? meta.toMonth : meta.month)}
                </span>
                <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                <span className="font-medium">
                  {frMonth(entry.kind === "mrr.undo" ? meta.month : meta.toMonth)}
                </span>
                <span className={cn("text-xs", signClass(meta.after ?? 0))}>
                  ({meta.after ? signedEur(meta.after) : "—"})
                </span>
              </p>
            ) : (
              meta &&
              (meta.before !== undefined || meta.after !== undefined) && (
                <p className="figure mt-0.5 flex items-center gap-1.5 text-sm">
                  <span className="text-muted-foreground">{meta.before ? eur(meta.before) : "—"}</span>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                  <span className={cn("font-medium", signClass(meta.after ?? 0))}>
                    {meta.after ? eur(meta.after) : "supprimé"}
                  </span>
                </p>
              )
            )}
            <p className="mt-0.5 text-xs text-muted-foreground">{entry.summary}</p>
          </li>
        );
      })}
    </ol>
  );
}

export function MovementSheet({
  open,
  onOpenChange,
  target,
  onTargetChange,
  data,
  scenario,
  lines,
  computed,
  year,
  catalog,
  catalogLoading,
  readOnly,
  onCreateVersion,
  onSave,
  busy,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: SheetTarget;
  onTargetChange: (target: SheetTarget) => void;
  data: VersionData;
  scenario: Scenario;
  lines: MrrLine[];
  computed: ScenarioComputation;
  year: number;
  catalog: CatalogItem[] | null;
  catalogLoading: boolean;
  readOnly: "validated" | "archived" | null;
  onCreateVersion: () => void;
  onSave: (request: EditRequest) => Promise<boolean>;
  busy: boolean;
}) {
  const closing = data.closingMonth;
  const idPrefix = useId();
  const forecastMonths = useMemo(
    () => monthRange(addMonths(closing, 1), data.horizon.end),
    [closing, data.horizon.end],
  );
  const allMonths = useMemo(() => monthRange(data.horizon.start, data.horizon.end), [data.horizon]);
  const lineById = useMemo(() => new Map(lines.map((l) => [l.id, l])), [lines]);
  const [form, setForm] = useState<Form | null>(null);
  const [history, setHistory] = useState<{
    title: string;
    filter: Parameters<typeof mrrMovementHistory>[1];
    entries: MovementHistoryEntry[] | null;
    loading: boolean;
    error: string;
  } | null>(null);
  const [confirm, setConfirm] = useState<ScenarioComputation["movements"][number] | null>(null);

  // Retour à la liste quand le panneau se ferme ou que la cible change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: réinitialisation volontaire à chaque changement de cible.
  useEffect(() => {
    setForm(null);
    setHistory(null);
  }, [open, target.month, target.type]);

  const visible = computed.movements.filter(
    (m) =>
      (target.type === "all" || m.type === target.type) &&
      (target.month ? m.month === target.month : m.month.startsWith(`${year}-`)),
  );
  const monthIsActual = target.month !== null && target.month <= closing;
  const locked = readOnly !== null;
  const canEdit = !locked && !monthIsActual;
  const total = visible.reduce((acc, m) => acc.plus(m.amount), ZERO);

  function openAdd(type: MovementType | "all") {
    const month =
      target.month && target.month > closing ? target.month : (forecastMonths[0] ?? addMonths(closing, 1));
    setForm({
      mode: "add",
      type: type === "all" ? "New" : type,
      sign: movementSign(type === "all" ? "New" : type),
      picked: null,
      draft: emptyDraft,
      month,
      origMonth: month,
      amount: "",
      scope: "future",
      endMonth: forecastMonths[forecastMonths.length - 1] ?? month,
    });
  }

  function openModify(m: ScenarioComputation["movements"][number]) {
    setForm({
      mode: "modify",
      type: m.type,
      sign: m.amount.lt(0) ? -1 : 1,
      picked: { kind: "line", lineId: m.lineId },
      draft: emptyDraft,
      month: m.month,
      origMonth: m.month,
      amount: m.amount.abs().toFixed(2).replace(/\.00$/, ""),
      scope: "future",
      endMonth: forecastMonths[forecastMonths.length - 1] ?? m.month,
    });
  }

  async function openHistory(title: string, filter: Parameters<typeof mrrMovementHistory>[1]) {
    setHistory({ title, filter, entries: null, loading: true, error: "" });
    try {
      const entries = await mrrMovementHistory(data.version.id, { ...filter, scenarioCode: scenario.code });
      setHistory({ title, filter, entries, loading: false, error: "" });
    } catch (e) {
      setHistory({
        title,
        filter,
        entries: null,
        loading: false,
        error: e instanceof Error ? e.message : "Historique indisponible.",
      });
    }
  }

  // ——— Formulaire : requête, aperçu, validation ———
  // Toutes les lignes sont proposées : le type final est celui de la règle DAX du code projet,
  // l'aperçu signale tout reclassement.
  const picker = useMemo<PickerOption[]>(() => {
    if (!form) return [];
    return lines.map((line) => ({
      line,
      previousMrr: new D(prevMrrOf(line, form.month)).toFixed(0),
      disabledReason: null,
    }));
  }, [form, lines]);

  const picked = form?.picked ?? null;
  const catalogItem =
    picked?.kind === "new" && picked.catalogKey
      ? (catalog ?? []).find((c) => catalogKeyOf(c) === picked.catalogKey)
      : undefined;
  const selectedLine = picked?.kind === "line" ? lineById.get(picked.lineId) : undefined;
  const draft: NewLineDraft =
    catalogItem && form && form.draft === emptyDraft
      ? {
          client: catalogItem.client,
          projectCode: catalogItem.projectCode,
          projectName: catalogItem.projectName ?? "",
          product: catalogItem.product,
          frequency: catalogItem.frequency,
          vatPercent: catalogItem.vatPercent,
        }
      : (form?.draft ?? emptyDraft);

  const shifting = form !== null && form.mode === "modify" && form.month !== form.origMonth;
  const request: EditRequest | null = (() => {
    if (!form || !form.picked) return null;
    const sign = form.sign;
    const raw = form.amount.trim();
    if (shifting) {
      return {
        kind: "movement",
        action: "shift",
        type: form.type,
        lineId: form.picked.kind === "line" ? form.picked.lineId : null,
        month: form.origMonth,
        toMonth: form.month,
        scope: "future",
        endMonth: null,
      } as EditRequest;
    }
    return {
      kind: "movement",
      action: form.mode,
      type: form.type,
      lineId: form.picked.kind === "line" ? form.picked.lineId : null,
      newLine: form.picked.kind === "new" ? draft : undefined,
      month: form.month,
      amount: raw === "" ? null : sign === -1 ? `-${raw}` : raw,
      scope: form.scope,
      endMonth: form.scope === "period" ? form.endMonth : null,
    } as EditRequest;
  })();

  const plan = (() => {
    if (!request || !form) return { plan: null, error: "" };
    if (
      form.picked?.kind === "new" &&
      (!draft.client.trim() || !draft.projectCode.trim() || !draft.product.trim())
    )
      return {
        plan: null,
        error: "Renseignez le client, le code projet et le produit de la nouvelle ligne.",
      };
    try {
      return {
        plan: planEdit(
          { lines, scenarioId: scenario.id, horizon: data.horizon, closingMonth: closing },
          request,
        ),
        error: "",
      };
    } catch (e) {
      return { plan: null, error: e instanceof Error ? e.message : "Saisie incomplète." };
    }
  })();

  const impact = (() => {
    if (!plan.plan || !form) return null;
    try {
      return previewImpact(
        computed.monthly,
        lines,
        plan.plan.afterLines,
        plan.plan.changedLineIds,
        data.horizon,
        closing,
      );
    } catch {
      return null;
    }
  })();

  const impactMonth = impact?.rows.find((r) => r.month === form?.month);
  const impactFrom = shifting ? impact?.rows.find((r) => r.month === form?.origMonth) : undefined;
  const needsAmount = form !== null && form.amount.trim() === "";
  const amountError =
    form && form.amount.trim() !== "" && !/^\d+([.,]\d{1,2})?$/.test(form.amount.trim())
      ? "Saisissez un montant positif (deux décimales au plus)."
      : "";

  async function submit() {
    if (!request || !form) return;
    const ok = await onSave(request);
    if (ok) setForm(null);
  }

  async function confirmDelete() {
    const m = confirm;
    if (!m) return;
    setConfirm(null);
    await onSave({
      kind: "movement",
      action: "cancel",
      type: m.type,
      lineId: m.lineId,
      month: m.month,
      scope: "future",
      endMonth: null,
    });
  }

  const deleteImpact = useMemo(() => {
    if (!confirm) return null;
    try {
      const p = planEdit(
        { lines, scenarioId: scenario.id, horizon: data.horizon, closingMonth: closing },
        {
          kind: "movement",
          action: "cancel",
          type: confirm.type,
          lineId: confirm.lineId,
          month: confirm.month,
          scope: "future",
          endMonth: null,
        },
      );
      return {
        error: "",
        ...previewImpact(computed.monthly, lines, p.afterLines, p.changedLineIds, data.horizon, closing),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Suppression impossible.", rows: [], yearEnds: [] };
    }
  }, [confirm, lines, scenario.id, data.horizon, closing, computed.monthly]);

  const typeItems = [
    { value: "all" as const, label: "Tous" },
    ...MOVEMENT_TYPES.map((t) => ({ value: t, label: t, dot: MOVEMENT_DOT[t] })),
  ];
  const monthIndex = target.month ? allMonths.indexOf(target.month) : -1;
  const title = target.type === "all" ? "Mouvements du MRR" : `${target.type}`;
  const periodLabel = target.month ? frMonth(target.month, true) : `année ${year}`;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="gap-0 overflow-hidden bg-canvas data-[side=right]:w-full data-[side=right]:sm:max-w-[680px]"
        aria-describedby={`${idPrefix}-desc`}
      >
        <SheetHeader className="gap-1 border-b pr-12">
          <SheetTitle className="font-heading text-lg font-semibold text-ink">
            {form
              ? form.mode === "add"
                ? "Ajouter un mouvement"
                : "Modifier le mouvement"
              : history
                ? "Historique"
                : title}
          </SheetTitle>
          <SheetDescription id={`${idPrefix}-desc`} className="text-xs">
            {scenario.code} · {scenario.label} · {periodLabel}
          </SheetDescription>
        </SheetHeader>

        {/* ——— Vue historique ——— */}
        {history && !form && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b px-4 py-2.5">
              <Button variant="ghost" size="sm" onClick={() => setHistory(null)}>
                <ArrowLeft aria-hidden /> Retour à la liste
              </Button>
              <span className="min-w-0 truncate text-sm font-medium text-ink">{history.title}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <HistoryTimeline entries={history.entries} loading={history.loading} error={history.error} />
            </div>
          </div>
        )}

        {/* ——— Liste ——— */}
        {!history && !form && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="space-y-3 border-b px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Segmented
                  label="Type de mouvement"
                  value={target.type}
                  onChange={(type) => onTargetChange({ ...target, type })}
                  items={typeItems}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Mois précédent"
                  disabled={monthIndex <= 0}
                  onClick={() => onTargetChange({ ...target, month: allMonths[monthIndex - 1] })}
                >
                  <ChevronLeft aria-hidden />
                </Button>
                <select
                  aria-label="Mois"
                  className={cn(field, "w-auto min-w-44")}
                  value={target.month ?? ""}
                  onChange={(e) => onTargetChange({ ...target, month: e.target.value || null })}
                >
                  <option value="">Toute l'année {year}</option>
                  {allMonths.map((m) => (
                    <option key={m} value={m}>
                      {frMonth(m, true)}
                      {m <= closing ? " (réel)" : ""}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Mois suivant"
                  disabled={monthIndex < 0 || monthIndex >= allMonths.length - 1}
                  onClick={() => onTargetChange({ ...target, month: allMonths[monthIndex + 1] })}
                >
                  <ChevronRight aria-hidden />
                </Button>
                <div className="ml-auto flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      openHistory(
                        `${target.type === "all" ? "Tous les mouvements" : target.type} · ${periodLabel}`,
                        {
                          ...(target.month ? { month: target.month } : {}),
                          ...(target.type !== "all" ? { type: target.type } : {}),
                        },
                      )
                    }
                  >
                    <History aria-hidden /> Historique
                  </Button>
                </div>
              </div>
              {target.type !== "all" && (
                <p className="text-xs text-muted-foreground">{TYPE_HELP[target.type]}</p>
              )}
            </div>

            {readOnly && (
              <div className="mx-4 mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-warning-tint px-3 py-2.5 text-sm text-warning">
                <LockKeyhole className="size-4 shrink-0" aria-hidden strokeWidth={1.8} />
                <span className="min-w-0 flex-1">
                  {readOnly === "validated"
                    ? `La version v${data.version.number} est validée : elle est figée.`
                    : "Version archivée : lecture seule."}
                </span>
                {readOnly === "validated" && (
                  <Button size="sm" variant="outline" onClick={onCreateVersion} disabled={busy}>
                    Créer la version v{data.version.number + 1} pour modifier
                  </Button>
                )}
              </div>
            )}
            {!locked && monthIsActual && (
              <div className="mx-4 mt-3 flex items-start gap-3 rounded-lg bg-info-tint px-3 py-2.5 text-sm text-info">
                <LockKeyhole className="mt-0.5 size-4 shrink-0" aria-hidden strokeWidth={1.8} />
                <span>
                  {frMonth(target.month, true)} est un mois réel (jusqu'à la clôture {frMonth(closing)}) : les
                  chiffres viennent des factures et ne se modifient pas ici. Choisissez un mois de prévision
                  pour saisir un mouvement.
                </span>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {visible.length === 0 ? (
                <div className="rounded-lg border border-dashed p-8 text-center">
                  <p className="text-sm font-medium text-ink">
                    {target.type === "all" ? "Aucun mouvement" : `Aucun ${target.type}`}{" "}
                    {target.month ? `en ${frMonth(target.month, true)}` : `en ${year}`}
                  </p>
                  {canEdit && (
                    <>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Ajoutez-en un : le pont du MRR se met à jour immédiatement.
                      </p>
                      <Button className="mt-4" onClick={() => openAdd(target.type)} disabled={busy}>
                        <Plus aria-hidden /> Ajouter un mouvement
                      </Button>
                    </>
                  )}
                </div>
              ) : (
                <ul className="divide-y rounded-lg border bg-card/60">
                  {visible.map((m) => {
                    return (
                      <li key={`${m.key}-${m.type}`} className="px-3 py-3">
                        <div className="flex items-start gap-3">
                          <span
                            className="mt-1.5 size-2.5 shrink-0 rounded-full"
                            style={{ background: MOVEMENT_DOT[m.type] }}
                            aria-hidden
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2">
                              <span className="truncate font-medium text-ink">
                                <ProjectText code={m.projectCode} name={m.projectName} />
                              </span>
                              <Badge variant="outline">{m.type}</Badge>
                              {(target.month === null || target.type === "all") && (
                                <span className="text-xs text-muted-foreground">{frMonth(m.month)}</span>
                              )}
                              {m.actual && <LockedMark>Réel</LockedMark>}
                            </div>
                            <div className="truncate text-xs text-muted-foreground">
                              {m.client || "—"}
                              {m.product ? ` · ${m.product}` : ""}
                            </div>
                            <div className="figure mt-1 text-xs text-muted-foreground">
                              MRR du code : {eur(m.previousMrr)}{" "}
                              <ArrowRight className="inline size-3" aria-hidden /> {eur(m.mrrAfter)}
                            </div>
                            {m.bySubCategory.length > 0 && (
                              <details className="mt-1.5 text-xs">
                                <summary className="cursor-pointer text-brand-text">
                                  Détail par sous-catégorie ({m.bySubCategory.length})
                                </summary>
                                <ul className="mt-1 space-y-0.5 rounded-md bg-muted/50 px-2 py-1.5">
                                  {m.bySubCategory.map((d) => (
                                    <li key={d.product} className="flex items-baseline justify-between gap-3">
                                      <span className="truncate text-ink-2">{d.product}</span>
                                      <span className="figure shrink-0 text-muted-foreground">
                                        {eur(d.previous)} → {eur(d.after)}{" "}
                                        <span className={signClass(d.delta)}>({signedEur(d.delta)})</span>
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}
                          </div>
                          <div
                            className={cn(
                              "figure shrink-0 text-right text-base font-medium",
                              signClass(m.amount),
                            )}
                          >
                            {signedEur(m.amount)}
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap justify-end gap-1">
                          {canEdit && !m.actual && (
                            <>
                              <Button variant="ghost" size="sm" onClick={() => openModify(m)} disabled={busy}>
                                <Pencil aria-hidden /> Modifier
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-destructive hover:text-destructive"
                                onClick={() => setConfirm(m)}
                                disabled={busy}
                              >
                                <Trash2 aria-hidden /> Supprimer
                              </Button>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              openHistory(`${m.projectCode} · ${m.type} · ${frMonth(m.month)}`, {
                                projectCode: m.projectCode,
                                month: m.month,
                                type: m.type,
                              })
                            }
                          >
                            <History aria-hidden /> Historique
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t bg-card/60 px-4 py-3">
              <div className="text-sm">
                <span className="text-muted-foreground">
                  {visible.length} mouvement{visible.length > 1 ? "s" : ""} ·{" "}
                </span>
                <span className={cn("figure font-medium", signClass(total))}>{signedEur(total)}</span>
              </div>
              {canEdit && visible.length > 0 && (
                <Button onClick={() => openAdd(target.type)} disabled={busy}>
                  <Plus aria-hidden /> Ajouter un mouvement
                </Button>
              )}
            </div>
          </div>
        )}

        {/* ——— Formulaire ——— */}
        {form && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
              {form.mode === "add" && (
                <div className="space-y-1.5">
                  <span className="text-sm font-medium text-ink" id={`${idPrefix}-type`}>
                    Type de mouvement
                  </span>
                  <div>
                    <Segmented
                      label="Type de mouvement"
                      value={form.type}
                      onChange={(type) =>
                        setForm({ ...form, type, sign: movementSign(type), picked: null, amount: "" })
                      }
                      items={MOVEMENT_TYPES.map((t) => ({ value: t, label: t, dot: MOVEMENT_DOT[t] }))}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">{TYPE_HELP[form.type]}</p>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor={`${idPrefix}-line`} className="text-sm font-medium text-ink">
                  Client, projet et produit
                </label>
                {form.mode === "add" ? (
                  <LinePicker
                    id={`${idPrefix}-line`}
                    options={picker}
                    catalog={catalog}
                    catalogLoading={catalogLoading}
                    value={form.picked}
                    onChange={(value) => setForm({ ...form, picked: value, draft: emptyDraft })}
                  />
                ) : (
                  selectedLine && (
                    <div className="rounded-lg border bg-card/60 px-3 py-2">
                      <div className="font-medium text-ink">{selectedLine.client}</div>
                      <div className="text-xs text-muted-foreground">
                        <ProjectText code={selectedLine.projectCode} name={selectedLine.projectName} /> ·{" "}
                        {selectedLine.product}
                      </div>
                    </div>
                  )
                )}
                {selectedLine && form.mode === "add" && (
                  <p className="text-xs text-muted-foreground">
                    MRR du mois précédent : {eur(prevMrrOf(selectedLine, form.month))} ·{" "}
                    {FREQUENCY_LABELS[selectedLine.frequency]}
                  </p>
                )}
              </div>

              {form.picked?.kind === "new" && (
                <fieldset className="grid grid-cols-2 gap-3 rounded-lg border bg-card/60 p-3">
                  <legend className="px-1 text-xs font-medium text-muted-foreground">
                    {catalogItem ? "Ligne connue de Fact_Revenue" : "Nouvelle ligne"} · modifiable
                  </legend>
                  {(
                    [
                      ["client", "Client *", 2],
                      ["projectCode", "Code projet (Long code) *", 1],
                      ["projectName", "Nom du projet", 1],
                      ["product", "Produit / sous-catégorie *", 2],
                    ] as const
                  ).map(([key, label, span]) => (
                    <div key={key} className={cn("space-y-1", span === 2 && "col-span-2")}>
                      <label htmlFor={`${idPrefix}-new-${key}`} className="text-xs font-medium text-ink-2">
                        {label}
                      </label>
                      <Input
                        id={`${idPrefix}-new-${key}`}
                        value={(draft[key] as string | null | undefined) ?? ""}
                        onChange={(e) => setForm({ ...form, draft: { ...draft, [key]: e.target.value } })}
                      />
                    </div>
                  ))}
                  <label className="space-y-1 text-xs font-medium text-ink-2">
                    Fréquence de facturation
                    <select
                      className={field}
                      value={draft.frequency}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          draft: { ...draft, frequency: e.target.value as NewLineDraft["frequency"] },
                        })
                      }
                    >
                      {FREQUENCIES.map((f) => (
                        <option key={f} value={f}>
                          {FREQUENCY_LABELS[f]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1 text-xs font-medium text-ink-2">
                    TVA
                    <select
                      className={field}
                      value={draft.vatPercent ?? ""}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          draft: {
                            ...draft,
                            vatPercent: e.target.value === "" ? null : (e.target.value as "0" | "20"),
                          },
                        })
                      }
                    >
                      <option value="">À compléter</option>
                      <option value="0">0 %</option>
                      <option value="20">20 %</option>
                    </select>
                  </label>
                </fieldset>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor={`${idPrefix}-month`} className="text-sm font-medium text-ink">
                    {form.mode === "modify" ? "Mois du mouvement" : "Mois d'effet"}
                  </label>
                  <div className="flex items-center gap-1.5">
                    {form.mode === "modify" && (
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="Décaler d'un mois plus tôt"
                        disabled={forecastMonths.indexOf(form.month) <= 0}
                        onClick={() => setForm({ ...form, month: addMonths(form.month, -1) })}
                      >
                        <ChevronLeft aria-hidden />
                      </Button>
                    )}
                    <select
                      id={`${idPrefix}-month`}
                      className={field}
                      value={form.month}
                      onChange={(e) => setForm({ ...form, month: e.target.value })}
                    >
                      {forecastMonths.map((m) => (
                        <option key={m} value={m}>
                          {frMonth(m, true)}
                          {form.mode === "modify" && m === form.origMonth ? " (actuel)" : ""}
                        </option>
                      ))}
                    </select>
                    {form.mode === "modify" && (
                      <Button
                        variant="outline"
                        size="icon-sm"
                        aria-label="Décaler d'un mois plus tard"
                        disabled={forecastMonths.indexOf(form.month) >= forecastMonths.length - 1}
                        onClick={() => setForm({ ...form, month: addMonths(form.month, 1) })}
                      >
                        <ChevronRight aria-hidden />
                      </Button>
                    )}
                  </div>
                  {shifting && (
                    <p className="text-xs text-brand-text">
                      Décalage : {frMonth(form.origMonth)} → {frMonth(form.month)}, le montant reste
                      identique.
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <label htmlFor={`${idPrefix}-amount`} className="text-sm font-medium text-ink">
                    Montant mensuel
                  </label>
                  <div className="relative">
                    <span
                      className={cn(
                        "pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm font-medium",
                        form.sign === 1 ? "text-success" : "text-destructive",
                      )}
                      aria-hidden
                    >
                      {form.sign === 1 ? "+" : "−"}
                    </span>
                    <Input
                      id={`${idPrefix}-amount`}
                      inputMode="decimal"
                      className="figure pr-8 pl-7 text-right"
                      placeholder="0"
                      value={form.amount}
                      disabled={shifting}
                      aria-invalid={amountError !== ""}
                      onChange={(e) => setForm({ ...form, amount: e.target.value.replace(",", ".") })}
                    />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
                      €
                    </span>
                  </div>
                  {selectedLine && form.type === "Churn" && (
                    <button
                      type="button"
                      className="text-xs text-brand-text underline-offset-2 hover:underline"
                      onClick={() =>
                        setForm({
                          ...form,
                          amount: new D(prevMrrOf(selectedLine, form.month)).toFixed(2).replace(/\.00$/, ""),
                        })
                      }
                    >
                      Arrêt total ({eur(prevMrrOf(selectedLine, form.month))})
                    </button>
                  )}
                  {amountError && <p className="text-xs text-destructive">{amountError}</p>}
                </div>
              </div>

              {shifting ? (
                <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                  Le mouvement change de mois. Le MRR de la ligne ne varie qu'entre les deux mois ; tous les
                  mois suivants gardent le même niveau. Pour changer aussi le montant, enregistrez d'abord le
                  décalage.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <span className="text-sm font-medium text-ink">Durée de l'effet</span>
                  <div className="space-y-1.5">
                    {SCOPE_OPTIONS.map((option) => (
                      <label
                        key={option.value}
                        className={cn(
                          "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
                          form.scope === option.value ? "border-brand bg-brand-tint/50" : "hover:bg-muted/60",
                        )}
                      >
                        <input
                          type="radio"
                          name={`${idPrefix}-scope`}
                          className="mt-1 accent-[var(--brand)]"
                          checked={form.scope === option.value}
                          onChange={() => setForm({ ...form, scope: option.value })}
                        />
                        <span>
                          <span className="block font-medium text-ink">{option.label}</span>
                          <span className="block text-xs text-muted-foreground">{option.hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  {form.scope === "period" && (
                    <label className="mt-2 block space-y-1 text-xs font-medium text-ink-2">
                      Dernier mois concerné
                      <select
                        className={field}
                        value={form.endMonth}
                        onChange={(e) => setForm({ ...form, endMonth: e.target.value })}
                      >
                        {forecastMonths
                          .filter((m) => m >= form.month)
                          .map((m) => (
                            <option key={m} value={m}>
                              {frMonth(m, true)}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </div>
              )}

              {/* Impact en direct */}
              <section aria-live="polite" className="rounded-lg border bg-card/70 p-3">
                <h3 className="text-sm font-semibold text-ink">Impact sur le pont du MRR</h3>
                {(needsAmount || !form.picked) && !plan.plan ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {form.picked
                      ? "Saisissez un montant pour voir l'impact."
                      : "Choisissez d'abord la ligne concernée."}
                  </p>
                ) : plan.error ? (
                  <p className="mt-1 text-sm text-destructive">{plan.error}</p>
                ) : plan.plan && impact ? (
                  <div className="mt-2 space-y-2 text-sm">
                    {shifting && (
                      <ShiftImpact
                        months={[form.origMonth, form.month]}
                        rows={[impactFrom, impactMonth]}
                        closing={closing}
                      />
                    )}
                    {!shifting && impactMonth && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">MRR de clôture {frMonth(form.month)}</span>
                        <span className="figure flex items-center gap-1.5">
                          {eur(impactMonth.before.closing)}{" "}
                          <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                          <span className="font-medium text-ink">{eur(impactMonth.after.closing)}</span>
                          <span
                            className={cn(
                              "text-xs",
                              signClass(impactMonth.after.closing.minus(impactMonth.before.closing)),
                            )}
                          >
                            ({signedEur(impactMonth.after.closing.minus(impactMonth.before.closing))})
                          </span>
                        </span>
                      </div>
                    )}
                    {impact.yearEnds.slice(0, 3).map((y) => (
                      <div key={y.year} className="flex items-center justify-between gap-3">
                        <span className="text-muted-foreground">MRR fin {y.year}</span>
                        <span className="figure flex items-center gap-1.5">
                          {eur(y.before)}{" "}
                          <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                          <span className="font-medium text-ink">{eur(y.after)}</span>
                          <span className={cn("text-xs", signClass(y.after.minus(y.before)))}>
                            ({signedEur(y.after.minus(y.before))})
                          </span>
                        </span>
                      </div>
                    ))}
                    {plan.plan.notes.map((note) => (
                      <p key={note} className="text-xs text-warning">
                        {note}
                      </p>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      {int(impact.rows.length)} mois du pont modifié(s).
                    </p>
                  </div>
                ) : null}
              </section>
            </div>
            <div className="flex items-center justify-end gap-2 border-t bg-card/60 px-4 py-3">
              <Button variant="outline" onClick={() => setForm(null)} disabled={busy}>
                Annuler
              </Button>
              <Button onClick={submit} disabled={busy || !plan.plan || amountError !== ""}>
                {busy
                  ? "Enregistrement…"
                  : form.mode === "add"
                    ? "Ajouter le mouvement"
                    : shifting
                      ? "Décaler le mouvement"
                      : "Enregistrer la modification"}
              </Button>
            </div>
          </div>
        )}
      </SheetContent>

      <AlertDialog open={confirm !== null} onOpenChange={(next) => !next && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer ce mouvement ?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm && (
                <>
                  {confirm.type} de {signedEur(confirm.amount)} pour le code {confirm.projectCode} en{" "}
                  {frMonth(confirm.month, true)}.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteImpact && (
            <div className="rounded-lg bg-muted/60 p-3 text-sm">
              {deleteImpact.error ? (
                <p className="text-destructive">{deleteImpact.error}</p>
              ) : (
                <>
                  <p className="text-muted-foreground">Le pont du MRR sera recalculé :</p>
                  {deleteImpact.yearEnds.slice(0, 2).map((y) => (
                    <p key={y.year} className="mt-1">
                      MRR fin {y.year} : <span className="figure">{eur(y.before)}</span> →{" "}
                      <span className="figure font-medium">{eur(y.after)}</span>{" "}
                      <span className={`figure ${signClass(y.after.minus(y.before))}`}>
                        ({signedEur(y.after.minus(y.before))})
                      </span>
                    </p>
                  ))}
                  <p className="mt-2 text-xs text-muted-foreground">
                    Vous pourrez annuler juste après (bouton « Annuler »).
                  </p>
                </>
              )}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Conserver</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={!!deleteImpact?.error}
              onClick={confirmDelete}
            >
              Supprimer le mouvement
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sheet>
  );
}
