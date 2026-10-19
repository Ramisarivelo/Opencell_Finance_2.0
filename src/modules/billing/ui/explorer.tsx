"use client";
import { ArrowDown, ArrowUp, Columns3, RotateCcw, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFormat } from "@/i18n/use-format";
import { sum } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import { type ColumnKey, type ForecastRow, REVENUE_COLUMNS, STATUSES } from "../engine/forecast/types";
import {
  EDITABLE,
  type Edits,
  explorerItems,
  type Filters,
  isCellEdited,
  NO_FILTERS,
  queryItems,
  resetCell,
  resetRow,
  type Sort,
  setCell,
  totalExVat,
  validateCell,
} from "./explorer-logic";

const PAGE = 50;
const DEFAULT_COLUMNS: ColumnKey[] = [
  "endCustomer",
  "longCode",
  "periodStartDate",
  "baseAmountExVat",
  "vatRate",
  "amountIncVat",
  "dueDate",
  "datePaymentExpected",
  "paymentStatus",
  "dealStatus",
  "note",
];
const MONEY_TOTALS: ColumnKey[] = ["baseAmountExVat", "amountVat", "amountIncVat"];

const field =
  "h-8 rounded-lg border border-input bg-background/70 px-2 text-sm text-ink outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

type Props = {
  forecasts: Record<string, ForecastRow[]>;
  edits: Edits;
  onEdits: (edits: Edits) => void;
  scenarioLabels: Record<string, string>;
};

/**
 * Explorateur des lignes générées : filtres, tri, choix des colonnes, édition en place avec
 * validation, marqueur « modifiée » et remise à zéro par cellule / ligne, totaux sur les
 * lignes filtrées. Pagination par 50 lignes : le DOM reste léger quelle que soit la taille.
 */
export function Explorer({ forecasts, edits, onEdits, scenarioLabels }: Props) {
  const t = useTranslations("billing");
  const f = useFormat();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<Sort>(null);
  const [columns, setColumns] = useState<ColumnKey[]>(DEFAULT_COLUMNS);
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<{ id: string; key: ColumnKey } | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const items = useMemo(() => explorerItems(forecasts, edits), [forecasts, edits]);
  const rows = useMemo(() => queryItems(items, filters, sort), [items, filters, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const safePage = Math.min(page, pages - 1);
  const shown = rows.slice(safePage * PAGE, (safePage + 1) * PAGE);
  const originals = useMemo(() => {
    const map = new Map<string, ForecastRow>();
    for (const [, list] of Object.entries(forecasts))
      for (const row of list) map.set(`${row.scenario}|${row.decisionId}`, row);
    return map;
  }, [forecasts]);
  const scenarios = Object.keys(forecasts);
  const months = useMemo(
    () =>
      [...new Set(items.map((i) => i.row.periodStartDate?.slice(0, 7)).filter(Boolean))].sort() as string[],
    [items],
  );
  const visible = REVENUE_COLUMNS.filter((c) => columns.includes(c.key));
  const diff = useMemo(
    () => ({
      rows: Object.keys(edits).length,
      cells: Object.values(edits).reduce((n, c) => n + Object.keys(c).length, 0),
    }),
    [edits],
  );
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), [editing]);

  function update(next: Partial<Filters>) {
    setFilters({ ...filters, ...next });
    setPage(0);
  }
  function commit() {
    if (!editing) return;
    const original = originals.get(editing.id);
    if (!original) return;
    const result = validateCell(editing.key, draft, original);
    if (!result.ok) {
      setError(t(`explorer.errors.${result.error}`));
      return;
    }
    onEdits(setCell(edits, original, editing.key, result.value));
    setEditing(null);
    setError(null);
  }
  function display(row: ForecastRow, key: ColumnKey, type: string) {
    const value = row[key] as string | null;
    if (value === null || value === "") return "—";
    if (type === "money") return f.number(value, 2);
    if (type === "rate") return f.percent(value, 1);
    if (type === "date") return f.date(value);
    return value;
  }

  return (
    <div className="glass space-y-3 p-4 md:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t("explorer.filters.scenario")}
          className={field}
          value={filters.scenario}
          onChange={(e) => update({ scenario: e.target.value })}
        >
          <option value="">{t("explorer.filters.allScenarios")}</option>
          {scenarios.map((s) => (
            <option key={s} value={s}>
              {scenarioLabels[s] ?? s}
            </option>
          ))}
        </select>
        <select
          aria-label={t("explorer.filters.status")}
          className={field}
          value={filters.status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="">{t("explorer.filters.allStatuses")}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`status.${s}`)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("explorer.filters.month")}
          className={field}
          value={filters.month}
          onChange={(e) => update({ month: e.target.value })}
        >
          <option value="">{t("explorer.filters.allMonths")}</option>
          {months.map((m) => (
            <option key={m} value={m}>
              {f.month(m)}
            </option>
          ))}
        </select>
        <input
          aria-label={t("explorer.filters.customer")}
          placeholder={t("explorer.filters.customer")}
          className={cn(field, "w-44")}
          value={filters.customer}
          onChange={(e) => update({ customer: e.target.value })}
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Popover>
            <PopoverTrigger render={<Button variant="outline" size="sm" />}>
              <Columns3 className="size-4" strokeWidth={1.8} />
              {t("explorer.columns.button", { count: columns.length })}
            </PopoverTrigger>
            <PopoverContent align="end" className="max-h-80 w-64 overflow-auto">
              <ul className="space-y-1.5">
                {REVENUE_COLUMNS.map((c) => (
                  <li key={c.key}>
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={columns.includes(c.key)}
                        onChange={(e) =>
                          setColumns(
                            e.target.checked ? [...columns, c.key] : columns.filter((k) => k !== c.key),
                          )
                        }
                      />
                      {c.header}
                    </label>
                  </li>
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm" aria-live="polite">
        <Badge variant={diff.cells ? "brand" : "secondary"}>
          {t("explorer.diff", { rows: diff.rows, cells: diff.cells })}
        </Badge>
        {diff.cells > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onEdits({})}>
            <RotateCcw className="size-3.5" strokeWidth={1.8} />
            {t("explorer.resetAll")}
          </Button>
        )}
        <span className="ml-auto text-muted-foreground">
          {t("explorer.count", { shown: f.number(rows.length, 0), total: f.number(items.length, 0) })}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="max-h-[32rem] overflow-auto rounded-lg border border-border">
        <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th
                className="sticky top-0 left-0 z-20 w-9 border-b bg-card px-2 py-2 backdrop-blur"
                aria-label={t("explorer.row")}
              />
              <th className="sticky top-0 z-10 border-b bg-card px-3 py-2 text-left text-xs font-semibold text-muted-foreground backdrop-blur">
                {t("explorer.scenario")}
              </th>
              <th className="sticky top-0 z-10 border-b bg-card px-3 py-2 text-left text-xs font-semibold text-muted-foreground backdrop-blur">
                {t("explorer.statusCol")}
              </th>
              {visible.map((c) => {
                const active = sort?.key === c.key;
                const numeric = c.type === "money" || c.type === "rate";
                return (
                  <th
                    key={c.key}
                    aria-sort={active ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"}
                    className="sticky top-0 z-10 border-b bg-card px-3 py-2 backdrop-blur"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setSort(
                          !active
                            ? { key: c.key, dir: "asc" }
                            : sort?.dir === "asc"
                              ? { key: c.key, dir: "desc" }
                              : null,
                        )
                      }
                      className={cn(
                        "flex w-full items-center gap-1 text-xs font-semibold whitespace-nowrap text-muted-foreground outline-none hover:text-ink focus-visible:ring-3 focus-visible:ring-ring/50",
                        numeric && "justify-end",
                      )}
                    >
                      {c.header}
                      {active &&
                        (sort?.dir === "asc" ? (
                          <ArrowUp className="size-3" />
                        ) : (
                          <ArrowDown className="size-3" />
                        ))}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => {
              const rowEdits = edits[item.id];
              return (
                <tr key={item.id} className="group/row hover:bg-accent/40">
                  <td className="sticky left-0 z-10 border-b bg-card px-2 py-1.5">
                    {rowEdits && (
                      <button
                        type="button"
                        title={t("explorer.resetRow")}
                        aria-label={t("explorer.resetRow")}
                        onClick={() => onEdits(resetRow(edits, item.id))}
                        className="grid size-6 place-items-center rounded text-brand-text outline-none hover:bg-brand-tint focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <Undo2 className="size-3.5" strokeWidth={1.8} />
                      </button>
                    )}
                  </td>
                  <td className="figure border-b px-3 py-1.5 text-xs text-muted-foreground">
                    {item.scenario}
                  </td>
                  <td className="border-b px-3 py-1.5">
                    <Badge
                      variant={
                        item.row.status === "READY"
                          ? "success"
                          : item.row.status === "INCOMPLETE"
                            ? "warning"
                            : "secondary"
                      }
                    >
                      {t(`status.${item.row.status}`)}
                    </Badge>
                  </td>
                  {visible.map((c) => {
                    const numeric = c.type === "money" || c.type === "rate";
                    const editable = c.key in EDITABLE;
                    const edited = isCellEdited(rowEdits, c.key);
                    const isEditing = editing?.id === item.id && editing.key === c.key;
                    return (
                      <td
                        key={c.key}
                        className={cn(
                          "border-b px-3 py-1.5 whitespace-nowrap",
                          numeric && "figure text-right",
                          edited && "bg-brand-tint/70",
                        )}
                      >
                        {isEditing ? (
                          <input
                            ref={inputRef}
                            aria-label={c.header}
                            aria-invalid={error ? true : undefined}
                            value={draft}
                            type={c.type === "date" ? "date" : "text"}
                            inputMode={numeric ? "decimal" : undefined}
                            onChange={(e) => {
                              setDraft(e.target.value);
                              setError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commit();
                              if (e.key === "Escape") {
                                setEditing(null);
                                setError(null);
                              }
                            }}
                            onBlur={() => {
                              if (!error) commit();
                              else {
                                setEditing(null);
                                setError(null);
                              }
                            }}
                            className={cn(
                              field,
                              "w-36",
                              numeric && "text-right",
                              error && "border-destructive",
                            )}
                          />
                        ) : (
                          <span className={cn("inline-flex items-center gap-1.5", numeric && "justify-end")}>
                            {edited && (
                              <>
                                <span aria-hidden className="size-1.5 rounded-full bg-brand" />
                                <span className="sr-only">{t("explorer.edited")}</span>
                              </>
                            )}
                            {editable ? (
                              <button
                                type="button"
                                title={t("explorer.edit")}
                                onClick={() => {
                                  setEditing({ id: item.id, key: c.key });
                                  setDraft(String(item.row[c.key] ?? ""));
                                  setError(null);
                                }}
                                className="max-w-64 truncate rounded px-1 text-inherit outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                              >
                                {display(item.row, c.key, c.type)}
                              </button>
                            ) : (
                              <span className="max-w-64 truncate">{display(item.row, c.key, c.type)}</span>
                            )}
                            {edited && c.key in edits[item.id] && (
                              <button
                                type="button"
                                title={t("explorer.resetCell")}
                                aria-label={t("explorer.resetCell")}
                                onClick={() => onEdits(resetCell(edits, item.id, c.key))}
                                className="grid size-5 place-items-center rounded text-brand-text outline-none hover:bg-brand-tint focus-visible:ring-3 focus-visible:ring-ring/50"
                              >
                                <Undo2 className="size-3" strokeWidth={1.8} />
                              </button>
                            )}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {shown.length === 0 && (
              <tr>
                <td colSpan={visible.length + 3} className="px-3 py-8 text-center text-muted-foreground">
                  {t("explorer.empty")}
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td className="sticky bottom-0 left-0 z-20 border-t bg-card" />
              <td
                colSpan={2}
                className="sticky bottom-0 z-10 border-t bg-card px-3 py-2 text-xs font-semibold text-muted-foreground"
              >
                {t("explorer.totals")}
              </td>
              {visible.map((c) => (
                <td
                  key={c.key}
                  className={cn(
                    "sticky bottom-0 z-10 border-t bg-card px-3 py-2 text-right text-sm font-semibold text-ink",
                    "figure",
                  )}
                >
                  {c.key === "baseAmountExVat"
                    ? f.number(totalExVat(rows), 2)
                    : MONEY_TOTALS.includes(c.key)
                      ? f.number(sum(rows.map((r) => r.row[c.key] ?? 0)).toFixed(2), 2)
                      : ""}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex items-center justify-between gap-3 text-sm">
        <Button variant="outline" size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
          {t("explorer.prev")}
        </Button>
        <span className="figure text-muted-foreground">
          {safePage + 1} / {pages}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={safePage >= pages - 1}
          onClick={() => setPage(safePage + 1)}
        >
          {t("explorer.nextPage")}
        </Button>
      </div>
    </div>
  );
}
