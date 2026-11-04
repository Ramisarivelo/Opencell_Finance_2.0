"use client";

import { ChevronLeft, ChevronRight, LoaderCircle, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/i18n/use-format";
import { cn } from "@/lib/utils";
import { bulkPatchLinesAction, deleteLineAction, listLines, patchLineAction } from "../actions";
import {
  type BillableSummary,
  type BillingFrequency,
  type EndCustomerSummary,
  FREQUENCIES,
  type Gap,
  LINE_KINDS,
  LINE_STATUSES,
  type LineFilter,
  type LineKind,
  type LinePatch,
  type LineRow,
  type LineStatus,
} from "../core/types";
import { parseVatRate, sameVatRate } from "../core/vat";
import { CommitDate, CommitSelect, CommitText } from "./line-cells";
import { LineDialog } from "./line-dialog";
import {
  FIELD,
  GAP_BORDER,
  lineLabel,
  parseDays,
  useActionRunner,
  useLatest,
  vatInput,
  vatLabel,
} from "./shared";
import { STICKY_HEAD } from "./sticky-table";

const PAGE_SIZE = 100;
/** Valeur du sélecteur de client facturé pour « celui du client final » (écrit `null`). */
const INHERIT = "";
const BULK_INHERIT = "__inherit__";
const GAP_FILTERS = ["any", "billable", "vat", "frequency", "firstBilling"] as const;
const HEAD = STICKY_HEAD;

type View = {
  query: string;
  kind: LineKind | "all";
  status: LineStatus | "all";
  gap: Gap | "any" | "all";
  offset: number;
};

type RowContext = {
  canEdit: boolean;
  showEnd: boolean;
  showSecondary: boolean;
  billableOptions: ReactNode;
  billableIds: ReadonlySet<string>;
  onToggle: (id: string, checked: boolean) => void;
  onPatch: (row: LineRow, patch: LinePatch) => Promise<boolean>;
  onEdit: (row: LineRow) => void;
  onDelete: (row: LineRow) => void;
  onOpenEnd?: (id: string) => void;
};

export type LinesGridProps = {
  canEdit: boolean;
  endCustomers: EndCustomerSummary[];
  billables: BillableSummary[];
  /** Restreint le tableau à un client final ou à un client facturé (fiche). */
  fixed?: { endCustomerId?: string; billableCustomerId?: string };
  initialFilter?: Partial<LineFilter>;
  /** Dans une fiche : sans colonnes secondaires, avec son propre bouton d'ajout. */
  compact?: boolean;
  /** Appelé (avec un délai) après une modification, pour actualiser les compteurs de la page. */
  onChanged?: () => void;
  /** Un changement de valeur recharge la page courante (données modifiées ailleurs). */
  reloadToken?: number;
  onOpenEnd?: (id: string) => void;
  /** Proposé quand la base est vide. */
  onGoImport?: () => void;
};

function InvoiceBadge() {
  const t = useTranslations("clients");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={t("grid.fromInvoicesHelp")}
            className="inline-flex cursor-help rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        }
      >
        <Badge variant="info">{t("grid.fromInvoices")}</Badge>
      </TooltipTrigger>
      <TooltipContent side="top">{t("grid.fromInvoicesHelp")}</TooltipContent>
    </Tooltip>
  );
}

/** Une ligne du tableau : mémorisée, pour qu'un enregistrement ne redessine pas les 99 autres. */
const LineRowView = memo(function LineRowView({
  row,
  selected,
  saving,
  ctx,
}: {
  row: LineRow;
  selected: boolean;
  saving: boolean;
  ctx: RowContext;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const readOnly = !ctx.canEdit;
  const isPs = row.kind === "ps";
  const label = lineLabel(row);
  const lacks = (gap: Gap) => row.gaps.includes(gap);

  const inheritLabel = row.effectiveBillableName
    ? t("grid.billableInherit", { name: row.effectiveBillableName })
    : t("grid.billableInheritNone");
  const knownBillable = row.billableCustomerId === null || ctx.billableIds.has(row.billableCustomerId);

  const vatHint =
    row.vatRate !== null
      ? undefined
      : row.effectiveVatRate !== null
        ? t("grid.vatInherited", { rate: vatLabel(row.effectiveVatRate, f) })
        : t("grid.vatMissing");

  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      aria-busy={saving}
      className={cn(row.status === "ended" && "text-muted-foreground", saving && "opacity-70")}
    >
      {ctx.canEdit && (
        <TableCell className="w-10">
          <Checkbox
            checked={selected}
            aria-label={t("grid.aria.select", { line: label })}
            onCheckedChange={(checked) => ctx.onToggle(row.id, checked === true)}
          />
        </TableCell>
      )}
      {ctx.showEnd && (
        <TableCell className="min-w-0 font-medium text-ink">
          {ctx.onOpenEnd ? (
            <button
              type="button"
              className="block max-w-[140px] truncate text-left hover:underline"
              title={row.endCustomerName}
              onClick={() => ctx.onOpenEnd?.(row.endCustomerId)}
            >
              {row.endCustomerName}
            </button>
          ) : (
            <span className="block max-w-[140px] truncate" title={row.endCustomerName}>
              {row.endCustomerName}
            </span>
          )}
        </TableCell>
      )}
      <TableCell className="min-w-0">
        {readOnly ? (
          <span className={cn(row.billableCustomerId === null && "text-muted-foreground")}>
            {row.effectiveBillableName ?? "—"}
          </span>
        ) : (
          <CommitSelect
            value={row.billableCustomerId ?? INHERIT}
            label={t("grid.aria.billable", { line: label })}
            className={cn(
              row.billableCustomerId === null && "text-muted-foreground",
              lacks("billable") && GAP_BORDER,
            )}
            onCommit={(next) => ctx.onPatch(row, { billableCustomerId: next === INHERIT ? null : next })}
          >
            <option value={INHERIT}>{inheritLabel}</option>
            {!knownBillable && row.billableCustomerId && (
              <option value={row.billableCustomerId}>
                {row.effectiveBillableName ?? row.billableCustomerId}
              </option>
            )}
            {ctx.billableOptions}
          </CommitSelect>
        )}
      </TableCell>
      <TableCell>
        <Badge variant={isPs ? "brand" : "info"}>{t(`kinds.${row.kind}`)}</Badge>
      </TableCell>
      {ctx.showSecondary && <TableCell className="figure text-xs">{row.shortCode || "—"}</TableCell>}
      <TableCell className="figure text-xs text-ink" title={row.notes ?? undefined}>
        {row.longCode}
      </TableCell>
      {ctx.showSecondary && (
        <TableCell className="min-w-0">
          <span
            className="block max-w-[140px] truncate"
            title={[row.projectCode, row.projectName].filter(Boolean).join(" · ") || undefined}
          >
            {row.projectName ?? row.projectCode ?? "—"}
          </span>
        </TableCell>
      )}
      <TableCell className="min-w-0">
        <span className="block max-w-[140px] truncate" title={row.product || undefined}>
          {row.product || "—"}
        </span>
      </TableCell>
      <TableCell className="min-w-0">
        {readOnly ? (
          <span>{row.frequency ? t(`frequencies.${row.frequency}`) : "—"}</span>
        ) : (
          <CommitSelect
            value={row.frequency ?? ""}
            disabled={isPs}
            title={isPs ? t("grid.psNoFrequency") : undefined}
            label={t("grid.aria.frequency", { line: label })}
            className={cn(lacks("frequency") && GAP_BORDER)}
            onCommit={(next) =>
              ctx.onPatch(row, { frequency: next === "" ? null : (next as BillingFrequency) })
            }
          >
            <option value="">—</option>
            {FREQUENCIES.map((frequency) => (
              <option key={frequency} value={frequency}>
                {t(`frequencies.${frequency}`)}
              </option>
            ))}
          </CommitSelect>
        )}
      </TableCell>
      <TableCell className="min-w-0">
        {readOnly ? (
          <div className="flex items-center gap-1.5">
            <span className="figure">{f.date(row.firstBillingDate)}</span>
            {row.firstBillingSource === "invoice" && <InvoiceBadge />}
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <CommitDate
              value={row.firstBillingDate ?? ""}
              label={t("grid.aria.firstBilling", { line: label })}
              className={cn("w-[116px]", lacks("firstBilling") && GAP_BORDER)}
              onInvalid={() => toast.error(t("errors.DATE_INVALID"))}
              onCommit={(next) => ctx.onPatch(row, { firstBillingDate: next === "" ? null : next })}
            />
            {row.firstBillingSource === "invoice" && <InvoiceBadge />}
          </div>
        )}
      </TableCell>
      <TableCell className="w-[88px] text-right">
        {readOnly ? (
          <span className={cn("figure", row.vatRate === null && "text-muted-foreground")}>
            {vatLabel(row.effectiveVatRate, f)}
          </span>
        ) : (
          <CommitText
            align="right"
            inputMode="decimal"
            value={vatInput(row.vatRate, f.lang)}
            placeholder={vatInput(row.effectiveVatRate, f.lang) || "—"}
            title={vatHint}
            label={t("grid.aria.vat", { line: label })}
            className={cn("w-[76px]", lacks("vat") && GAP_BORDER)}
            onCommit={async (next) => {
              if (next === "") return ctx.onPatch(row, { vatRate: null });
              if (parseVatRate(next) === null) {
                toast.error(t("errors.VAT_INVALID", { value: next }));
                return false;
              }
              if (sameVatRate(next, row.vatRate)) return true;
              return ctx.onPatch(row, { vatRate: next });
            }}
          />
        )}
      </TableCell>
      <TableCell className="w-[84px] text-right">
        {readOnly ? (
          <span className={cn("figure", row.paymentDelayDays === null && "text-muted-foreground")}>
            {row.effectiveDelayDays ?? "—"}
          </span>
        ) : (
          <CommitText
            align="right"
            inputMode="numeric"
            value={row.paymentDelayDays?.toString() ?? ""}
            placeholder={row.effectiveDelayDays?.toString() ?? "—"}
            title={
              row.paymentDelayDays === null && row.effectiveDelayDays !== null
                ? t("grid.delayInherited", { days: row.effectiveDelayDays })
                : undefined
            }
            label={t("grid.aria.delay", { line: label })}
            className="w-[72px]"
            onCommit={async (next) => {
              const days = parseDays(next);
              if (days === undefined) {
                toast.error(t("errors.DELAY_INVALID"));
                return false;
              }
              if (days === row.paymentDelayDays) return true;
              return ctx.onPatch(row, { paymentDelayDays: days });
            }}
          />
        )}
      </TableCell>
      <TableCell className="min-w-0">
        {readOnly ? (
          <Badge variant={row.status === "active" ? "success" : "secondary"}>
            {t(`lineStatus.${row.status}`)}
          </Badge>
        ) : (
          <CommitSelect
            value={row.status}
            label={t("grid.aria.status", { line: label })}
            onCommit={(next) => ctx.onPatch(row, { status: next as LineStatus })}
          >
            {LINE_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`lineStatus.${status}`)}
              </option>
            ))}
          </CommitSelect>
        )}
      </TableCell>
      <TableCell className="min-w-0">
        {row.gaps.length === 0 ? (
          "—"
        ) : (
          <div className="flex flex-wrap gap-1">
            {row.gaps.map((gap) => (
              <Badge key={gap} variant="warning">
                {t(`gaps.${gap}`)}
              </Badge>
            ))}
          </div>
        )}
      </TableCell>
      {ctx.canEdit && (
        <TableCell className="w-[84px]">
          <div className="flex items-center justify-end gap-0.5">
            {saving && (
              <LoaderCircle
                role="status"
                aria-label={t("grid.saving")}
                className="size-4 animate-spin text-muted-foreground"
              />
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("grid.aria.edit", { line: label })}
              onClick={() => ctx.onEdit(row)}
            >
              <Pencil aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-destructive hover:text-destructive"
              aria-label={t("grid.aria.delete", { line: label })}
              onClick={() => ctx.onDelete(row)}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        </TableCell>
      )}
    </TableRow>
  );
});

/** Modification en masse : seuls les champs renseignés sont envoyés. */
function BulkBar({
  count,
  billableOptions,
  busy,
  onApply,
  onClear,
}: {
  count: number;
  billableOptions: ReactNode;
  busy: boolean;
  onApply: (patch: LinePatch) => Promise<boolean>;
  onClear: () => void;
}) {
  const t = useTranslations("clients");
  const [frequency, setFrequency] = useState("");
  const [firstBilling, setFirstBilling] = useState("");
  const [billable, setBillable] = useState("");
  const [vat, setVat] = useState("");

  async function apply() {
    const patch: LinePatch = {};
    if (frequency) patch.frequency = frequency as BillingFrequency;
    if (firstBilling) patch.firstBillingDate = firstBilling;
    if (billable) patch.billableCustomerId = billable === BULK_INHERIT ? null : billable;
    const vatText = vat.trim();
    if (vatText !== "") {
      if (parseVatRate(vatText) === null) {
        toast.error(t("errors.VAT_INVALID", { value: vatText }));
        return;
      }
      patch.vatRate = vatText;
    }
    if (Object.keys(patch).length === 0) {
      toast.error(t("grid.bulk.nothing"));
      return;
    }
    if (await onApply(patch)) {
      setFrequency("");
      setFirstBilling("");
      setBillable("");
      setVat("");
    }
  }

  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap items-end gap-3 rounded-md border border-brand/30 bg-brand-tint/50 p-3">
      <legend className="sr-only">{t("grid.bulk.legend")}</legend>
      <p className="self-center text-sm font-medium text-ink" aria-live="polite">
        {t("grid.bulk.selected", { count })}
      </p>
      <label className="space-y-1 text-xs font-medium text-ink-2">
        {t("grid.columns.frequency")}
        <select
          className={cn(FIELD, "h-8 w-40")}
          disabled={busy}
          value={frequency}
          onChange={(event) => setFrequency(event.target.value)}
        >
          <option value="">{t("grid.bulk.keep")}</option>
          {FREQUENCIES.map((value) => (
            <option key={value} value={value}>
              {t(`frequencies.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1 text-xs font-medium text-ink-2">
        {t("grid.columns.firstBilling")}
        <Input
          type="date"
          className="figure h-8 w-40 px-2 text-sm"
          disabled={busy}
          value={firstBilling}
          onChange={(event) => setFirstBilling(event.target.value)}
        />
      </label>
      <label className="space-y-1 text-xs font-medium text-ink-2">
        {t("grid.columns.billable")}
        <select
          className={cn(FIELD, "h-8 w-56")}
          disabled={busy}
          value={billable}
          onChange={(event) => setBillable(event.target.value)}
        >
          <option value="">{t("grid.bulk.keep")}</option>
          <option value={BULK_INHERIT}>{t("grid.bulk.inherit")}</option>
          {billableOptions}
        </select>
      </label>
      <label className="space-y-1 text-xs font-medium text-ink-2">
        {t("grid.columns.vat")}
        <Input
          inputMode="decimal"
          className="figure h-8 w-24 px-2 text-right text-sm"
          disabled={busy}
          value={vat}
          placeholder={t("grid.bulk.keep")}
          onChange={(event) => setVat(event.target.value)}
        />
      </label>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy} onClick={() => void apply()}>
          {busy ? t("common.saving") : t("grid.bulk.apply", { count })}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
          {t("grid.bulk.clear")}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * Tableau des lignes de facturation : filtré et paginé côté serveur, avec ÉDITION EN PLACE de la
 * périodicité, de la première facturation, de la TVA, du délai, du client facturé et du statut (aucune
 * fenêtre : la fenêtre ne sert qu'à l'identité d'une ligne) et modification en masse des lignes cochées.
 */
export function LinesGrid({
  canEdit,
  endCustomers,
  billables,
  fixed,
  initialFilter,
  compact = false,
  onChanged,
  reloadToken = 0,
  onOpenEnd,
  onGoImport,
}: LinesGridProps) {
  const t = useTranslations("clients");
  const f = useFormat();
  const run = useActionRunner();
  const runRef = useLatest(run);
  const tRef = useLatest(t);
  const onChangedRef = useLatest(onChanged);

  const [search, setSearch] = useState(initialFilter?.search ?? "");
  const [view, setView] = useState<View>(() => ({
    query: (initialFilter?.search ?? "").trim(),
    kind: initialFilter?.kind ?? "all",
    // « Actives » par défaut ; `status: undefined` explicite = toutes.
    status: initialFilter && "status" in initialFilter ? (initialFilter.status ?? "all") : "active",
    gap: initialFilter?.gap ?? "all",
    offset: 0,
  }));
  const [rows, setRows] = useState<LineRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState<Record<string, number>>({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [dialog, setDialog] = useState<{ line: LineRow | null } | null>(null);
  const [deleting, setDeleting] = useState<LineRow | null>(null);

  /** Modifie un critère et revient à la première page (sauf si le décalage est précisé). */
  const change = useCallback(
    (patch: Partial<View>) => setView((current) => ({ ...current, offset: 0, ...patch })),
    [],
  );

  // Recherche : 300 ms de repos avant d'interroger le serveur.
  useEffect(() => {
    const id = setTimeout(() => {
      const next = search.trim();
      setView((current) => (current.query === next ? current : { ...current, query: next, offset: 0 }));
    }, 300);
    return () => clearTimeout(id);
  }, [search]);

  const filter = useMemo<LineFilter>(
    () => ({
      search: view.query || undefined,
      kind: view.kind === "all" ? undefined : view.kind,
      status: view.status === "all" ? undefined : view.status,
      gap: view.gap === "all" ? undefined : view.gap,
      endCustomerId: fixed?.endCustomerId,
      billableCustomerId: fixed?.billableCustomerId,
      offset: view.offset,
      limit: PAGE_SIZE,
    }),
    [view, fixed?.endCustomerId, fixed?.billableCustomerId],
  );

  // Les réponses arrivent dans le désordre quand on tape vite : seule la plus récente est retenue.
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const page = await listLines(filter);
      if (id !== requestId.current) return;
      if (page.rows.length === 0 && page.total > 0 && (filter.offset ?? 0) > 0) {
        // La page n'existe plus (lignes supprimées ou filtrées) : retour à la dernière.
        change({ offset: Math.floor((page.total - 1) / PAGE_SIZE) * PAGE_SIZE });
        return;
      }
      setRows(page.rows);
      setTotal(page.total);
      setFailed(false);
      setLoaded(true);
      // La sélection ne garde que des lignes visibles.
      setSelected((current) => {
        const visible = new Set(page.rows.map((row) => row.id));
        const kept = [...current].filter((rowId) => visible.has(rowId));
        return kept.length === current.size ? current : new Set(kept);
      });
    } catch (error) {
      if (id !== requestId.current) return;
      setFailed(true);
      toast.error(
        tRef.current("errors.UNEXPECTED", {
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [filter, change, tRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reloadToken` sert de déclencheur de rechargement.
  useEffect(() => {
    void load();
  }, [load, reloadToken]);

  // Prévient le parent 1,5 s après la dernière modification (et à la fermeture si une est en attente).
  const pendingChange = useRef(false);
  const changeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const notifyChanged = useCallback(() => {
    pendingChange.current = true;
    clearTimeout(changeTimer.current);
    changeTimer.current = setTimeout(() => {
      pendingChange.current = false;
      onChangedRef.current?.();
    }, 1500);
  }, [onChangedRef]);
  useEffect(
    () => () => {
      clearTimeout(changeTimer.current);
      if (pendingChange.current) {
        pendingChange.current = false;
        onChangedRef.current?.();
      }
    },
    [onChangedRef],
  );

  const replaceRows = useCallback((next: LineRow[]) => {
    const byId = new Map(next.map((row) => [row.id, row]));
    setRows((current) => current.map((row) => byId.get(row.id) ?? row));
  }, []);

  const markSaving = useCallback((id: string, delta: 1 | -1) => {
    setSaving((current) => {
      const count = (current[id] ?? 0) + delta;
      const copy = { ...current };
      if (count <= 0) delete copy[id];
      else copy[id] = count;
      return copy;
    });
  }, []);

  /** Enregistre un champ : la ligne est remplacée par celle du serveur, ou la valeur précédente revient. */
  const patchRow = useCallback(
    async (row: LineRow, patch: LinePatch): Promise<boolean> => {
      markSaving(row.id, 1);
      try {
        const result = await runRef.current(() => patchLineAction(row.id, patch));
        if (!result.ok) return false;
        replaceRows([result.data]);
        notifyChanged();
        return true;
      } finally {
        markSaving(row.id, -1);
      }
    },
    [markSaving, replaceRows, notifyChanged, runRef],
  );

  const toggle = useCallback((id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Les 20 000 options (100 lignes × les clients facturés) sont construites une fois pour toutes les lignes ;
  // elles ne sont recalculées que si les clients facturés changent vraiment (la référence change à chaque
  // actualisation de l'état de la page).
  const optionsKey = billables.map((billable) => `${billable.id}\u0000${billable.name}`).join("\u0001");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `optionsKey` résume `billables`.
  const billableOptions = useMemo(
    () =>
      billables.map((billable) => (
        <option key={billable.id} value={billable.id}>
          {billable.name}
        </option>
      )),
    [optionsKey],
  );
  const billableIds = useMemo(() => new Set(billables.map((billable) => billable.id)), [billables]);

  const showEnd = !fixed?.endCustomerId;
  const showSecondary = !compact;
  const ctx = useMemo<RowContext>(
    () => ({
      canEdit,
      showEnd,
      showSecondary,
      billableOptions,
      billableIds,
      onToggle: toggle,
      onPatch: patchRow,
      onEdit: (row) => setDialog({ line: row }),
      onDelete: setDeleting,
      onOpenEnd,
    }),
    [canEdit, showEnd, showSecondary, billableOptions, billableIds, toggle, patchRow, onOpenEnd],
  );

  async function applyBulk(patch: LinePatch): Promise<boolean> {
    const chosen = rows.filter((row) => selected.has(row.id));
    if (chosen.length === 0) return false;
    // Un service (PS) n'a pas de périodicité : il reçoit les autres champs, pas celle-ci.
    const { frequency, ...others } = patch;
    const groups: { rows: LineRow[]; patch: LinePatch }[] = [];
    let skippedPs = 0;
    if (frequency === undefined) groups.push({ rows: chosen, patch });
    else {
      const mrr = chosen.filter((row) => row.kind === "mrr");
      const ps = chosen.filter((row) => row.kind === "ps");
      skippedPs = ps.length;
      if (mrr.length > 0) groups.push({ rows: mrr, patch });
      if (ps.length > 0 && Object.keys(others).length > 0) groups.push({ rows: ps, patch: others });
    }
    if (groups.length === 0) {
      toast.error(t("grid.bulk.onlyPs"));
      return false;
    }
    setBulkBusy(true);
    let updated: LineRow[] = [];
    let ok = true;
    for (const group of groups) {
      const result = await run(() =>
        bulkPatchLinesAction(
          group.rows.map((row) => row.id),
          group.patch,
        ),
      );
      if (!result.ok) {
        ok = false;
        break;
      }
      updated = updated.concat(result.data);
    }
    setBulkBusy(false);
    if (updated.length > 0) {
      replaceRows(updated);
      notifyChanged();
    }
    if (!ok) return false;
    toast.success(t("grid.bulk.done", { count: updated.length }));
    if (skippedPs > 0) toast.info(t("grid.bulk.skippedPs", { count: skippedPs }));
    setSelected(new Set());
    return true;
  }

  async function confirmDelete() {
    const row = deleting;
    if (!row) return;
    setDeleting(null);
    markSaving(row.id, 1);
    const result = await run(() => deleteLineAction(row.id));
    markSaving(row.id, -1);
    if (!result.ok) return;
    toast.success(t("grid.delete.done"));
    setRows((current) => current.filter((existing) => existing.id !== row.id));
    setTotal((current) => Math.max(0, current - 1));
    setSelected((current) => {
      if (!current.has(row.id)) return current;
      const next = new Set(current);
      next.delete(row.id);
      return next;
    });
    notifyChanged();
  }

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someSelected = rows.some((row) => selected.has(row.id));
  const filtered = view.query !== "" || view.kind !== "all" || view.status !== "all" || view.gap !== "all";
  const from = total === 0 ? 0 : view.offset + 1;
  const to = view.offset + rows.length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className={cn("relative min-w-56 flex-1", compact ? "max-w-xs" : "max-w-md")}>
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            className="pl-9"
            value={search}
            placeholder={t("grid.search")}
            aria-label={t("grid.search")}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <select
          className={cn(FIELD, "w-36")}
          aria-label={t("grid.filters.kind")}
          value={view.kind}
          onChange={(event) => change({ kind: event.target.value as View["kind"] })}
        >
          <option value="all">{t("grid.filters.kindAll")}</option>
          {LINE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {t(`kinds.${kind}`)}
            </option>
          ))}
        </select>
        <select
          className={cn(FIELD, "w-36")}
          aria-label={t("grid.filters.status")}
          value={view.status}
          onChange={(event) => change({ status: event.target.value as View["status"] })}
        >
          <option value="all">{t("grid.filters.statusAll")}</option>
          {LINE_STATUSES.map((status) => (
            <option key={status} value={status}>
              {t(`grid.filters.status_${status}`)}
            </option>
          ))}
        </select>
        <select
          className={cn(FIELD, "w-56")}
          aria-label={t("grid.filters.gap")}
          value={view.gap}
          onChange={(event) => change({ gap: event.target.value as View["gap"] })}
        >
          <option value="all">{t("grid.filters.gapAll")}</option>
          {GAP_FILTERS.map((gap) => (
            <option key={gap} value={gap}>
              {t(`grid.filters.gap_${gap}`)}
            </option>
          ))}
        </select>
        <div className="ml-auto flex items-center gap-3">
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {t("grid.total", { count: total })}
          </span>
          {canEdit && (
            <Button
              variant={compact ? "outline" : "default"}
              size="sm"
              onClick={() => setDialog({ line: null })}
            >
              <Plus aria-hidden /> {t("grid.add")}
            </Button>
          )}
        </div>
      </div>

      {canEdit && selected.size > 0 && (
        <BulkBar
          count={selected.size}
          billableOptions={billableOptions}
          busy={bulkBusy}
          onApply={applyBulk}
          onClear={() => setSelected(new Set())}
        />
      )}

      {rows.length === 0 ? (
        <div className="space-y-3 rounded-md border border-dashed py-8 text-center" aria-busy={loading}>
          {!loaded && loading ? (
            <p className="text-sm text-muted-foreground">{t("grid.loading")}</p>
          ) : failed ? (
            <>
              <p className="text-sm text-muted-foreground">{t("grid.failed")}</p>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                {t("grid.retry")}
              </Button>
            </>
          ) : filtered ? (
            <p className="text-sm text-muted-foreground">{t("grid.noMatch")}</p>
          ) : (
            <>
              <p className="font-medium text-ink">{t("grid.empty")}</p>
              <p className="mx-auto max-w-lg text-sm text-muted-foreground">
                {compact ? t("grid.emptyCompactHint") : t("grid.emptyHint")}
              </p>
              {!compact && canEdit && onGoImport && (
                <Button variant="outline" onClick={onGoImport}>
                  {t("grid.goImport")}
                </Button>
              )}
            </>
          )}
        </div>
      ) : (
        <div
          className={cn("overflow-y-auto rounded-md border", compact ? "max-h-[55vh]" : "max-h-[70vh]")}
          aria-busy={loading}
        >
          {/* Tableau compact : les cellules passent à la ligne au lieu de faire défiler horizontalement. */}
          <table
            className={cn(
              "w-full caption-bottom text-xs transition-opacity [&_td]:px-2 [&_th]:px-2 [&_td]:whitespace-normal",
              loading && "opacity-60",
            )}
          >
            <caption className="sr-only">{t("grid.caption")}</caption>
            <TableHeader>
              <TableRow className="border-b-0 hover:bg-transparent">
                {canEdit && (
                  <TableHead className={cn(HEAD, "w-10")}>
                    <Checkbox
                      checked={allSelected}
                      indeterminate={someSelected && !allSelected}
                      aria-label={t("grid.aria.selectAll")}
                      onCheckedChange={(checked) =>
                        setSelected(checked === true ? new Set(rows.map((row) => row.id)) : new Set())
                      }
                    />
                  </TableHead>
                )}
                {showEnd && <TableHead className={HEAD}>{t("grid.columns.endCustomer")}</TableHead>}
                <TableHead className={HEAD}>{t("grid.columns.billable")}</TableHead>
                <TableHead className={HEAD}>{t("grid.columns.kind")}</TableHead>
                {showSecondary && <TableHead className={HEAD}>{t("grid.columns.shortCode")}</TableHead>}
                <TableHead className={HEAD}>{t("grid.columns.longCode")}</TableHead>
                {showSecondary && <TableHead className={HEAD}>{t("grid.columns.project")}</TableHead>}
                <TableHead className={HEAD}>{t("grid.columns.product")}</TableHead>
                <TableHead className={HEAD}>{t("grid.columns.frequency")}</TableHead>
                <TableHead className={HEAD}>{t("grid.columns.firstBilling")}</TableHead>
                <TableHead className={cn(HEAD, "text-right")}>{t("grid.columns.vat")}</TableHead>
                <TableHead className={cn(HEAD, "text-right")}>{t("grid.columns.delay")}</TableHead>
                <TableHead className={HEAD}>{t("grid.columns.status")}</TableHead>
                <TableHead className={HEAD}>{t("grid.columns.gaps")}</TableHead>
                {canEdit && (
                  <TableHead className={HEAD}>
                    <span className="sr-only">{t("grid.columns.actions")}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <LineRowView
                  key={row.id}
                  row={row}
                  selected={selected.has(row.id)}
                  saving={(saving[row.id] ?? 0) > 0}
                  ctx={ctx}
                />
              ))}
            </TableBody>
          </table>
        </div>
      )}

      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {t("grid.range", { from: f.number(from, 0), to: f.number(to, 0), total: f.number(total, 0) })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={view.offset === 0 || loading}
              onClick={() => change({ offset: Math.max(0, view.offset - PAGE_SIZE) })}
            >
              <ChevronLeft aria-hidden /> {t("grid.previous")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={view.offset + PAGE_SIZE >= total || loading}
              onClick={() => change({ offset: view.offset + PAGE_SIZE })}
            >
              {t("grid.next")} <ChevronRight aria-hidden />
            </Button>
          </div>
        </div>
      )}

      {canEdit && (
        <LineDialog
          open={dialog !== null}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          line={dialog?.line ?? null}
          endCustomers={endCustomers}
          billables={billables}
          lockedEndCustomerId={fixed?.endCustomerId}
          onSaved={() => {
            setDialog(null);
            void load();
            notifyChanged();
          }}
        />
      )}

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("grid.delete.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("grid.delete.body", { line: deleting ? lineLabel(deleting) : "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmDelete()}>{t("common.delete")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
