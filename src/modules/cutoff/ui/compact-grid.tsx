"use client";
import { ChevronRight, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { cn } from "@/lib/utils";
import type { ColumnDef, CutoffEngine } from "../core/engine";
import type { Row } from "../core/types";
import { columnLabel } from "./columns";
import { localizeSource } from "./localize";

const PAGE_SIZE = 100;
const NUMERIC = new Set(["money", "rate", "percentage", "integer", "ratio"]);

/** Liseré gauche de la ligne : rien quand tout va bien, la couleur du problème sinon. */
const EDGE: Record<string, string | undefined> = {
  valide_avertissement: "var(--warning)",
  invalide: "var(--destructive)",
  exclue: "var(--muted-foreground)",
  sans_pca: "var(--muted-foreground)",
};

/** Une ligne affichée : le moteur dont elle relève, ses valeurs saisies et calculées, ses actions. */
export type GridItem = {
  id: string;
  /** Pastille de type (FAE, AAE) quand la grille mélange plusieurs types. */
  type?: string;
  engine: CutoffEngine;
  row: Row;
  computed: Row;
  status: string;
  onEdit: (key: string, value: string) => void;
  onDelete: () => void;
};

/** Colonne d'affichage : une ou deux valeurs superposées pour tenir dans la largeur. */
export type GridColumn = {
  id: string;
  keys: string[];
  /** Clé de traduction de l'en-tête ; par défaut, l'en-tête de la première valeur. */
  labelKey?: string;
  /** Largeur en pourcentage du tableau ; vide : prend la place restante. */
  width?: string;
  /** Sous cette largeur d'écran, la colonne passe dans le détail de la ligne. */
  collapseBelow?: "xl";
};

/**
 * Grille de saisie façon tableur, qui tient dans la largeur du cadre : champs transparents jusqu'au
 * survol, dates superposées, et le reste (compte, raisons, source…) dans un détail repliable par ligne.
 */
export function CompactGrid({
  items,
  columns,
  disabled,
}: {
  items: GridItem[];
  columns: GridColumn[];
  disabled: boolean;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const showType = items.some((item) => item.type);
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const start = current * PAGE_SIZE;
  const visible = items.slice(start, start + PAGE_SIZE);
  const inGrid = new Set(columns.flatMap((c) => c.keys));
  const collapsed = new Set(columns.filter((c) => c.collapseBelow).flatMap((c) => c.keys));
  const span = columns.length + 1 + (showType ? 1 : 0);

  return (
    <div>
      <div data-scroll="" className="max-h-[64vh] overflow-y-auto overflow-x-clip">
        <table className="data-table table-fixed">
          <thead>
            <tr>
              {showType && <th className="w-16 pl-4">{t("closing.grid.type")}</th>}
              {columns.map((c, n) => (
                <th
                  key={c.id}
                  style={c.width ? { width: c.width } : undefined}
                  className={cn(
                    NUMERIC.has(firstKind(items, c.keys[0])) && "text-right",
                    c.collapseBelow && "hidden xl:table-cell",
                    n === 0 && !showType && "pl-4",
                  )}
                >
                  {c.labelKey ? t(c.labelKey) : columnLabel(t, c.keys[0])}
                </th>
              ))}
              <th className="w-[76px]">
                <span className="sr-only">{t("columns.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((item, offset) => {
              const expanded = open === item.id;
              const edge = EDGE[item.status];
              const statusLabel = t(
                `grid.statuses.${EDGE[item.status] || item.status === "valide" ? item.status : "vide"}`,
              );
              const detail = item.engine.columns.filter((c) => !inGrid.has(c.key) || collapsed.has(c.key));
              return (
                <Fragment key={item.id}>
                  <tr aria-expanded={expanded} title={statusLabel}>
                    {showType && (
                      <td className="pl-4" style={edge ? { boxShadow: `inset 3px 0 0 ${edge}` } : undefined}>
                        <Badge variant={item.type === "AAE" ? "warning" : "brand"}>{item.type}</Badge>
                        <span className="sr-only">{statusLabel}</span>
                      </td>
                    )}
                    {columns.map((c, n) => (
                      <td
                        key={c.id}
                        style={
                          n === 0 && !showType && edge ? { boxShadow: `inset 3px 0 0 ${edge}` } : undefined
                        }
                        className={cn(
                          "px-1 py-1",
                          c.keys.length > 1 && "space-y-0.5",
                          c.collapseBelow && "hidden xl:table-cell",
                          n === 0 && !showType && "pl-3",
                        )}
                      >
                        {c.keys.map((key) => {
                          const def = item.engine.columns.find((d) => d.key === key);
                          return def ? (
                            <Value
                              key={key}
                              item={item}
                              def={def}
                              stacked={c.keys.length > 1}
                              disabled={disabled}
                              f={f}
                              t={t}
                            />
                          ) : null;
                        })}
                      </td>
                    ))}
                    <td className="px-1 py-1">
                      <div className="flex justify-end gap-0.5 pr-2">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-expanded={expanded}
                          aria-label={t("closing.grid.details")}
                          title={t("closing.grid.details")}
                          onClick={() => setOpen(expanded ? null : item.id)}
                        >
                          <ChevronRight
                            strokeWidth={1.8}
                            className={cn("transition-transform", expanded && "rotate-90")}
                          />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={t("grid.delete", { line: start + offset + 1 })}
                          title={t("closing.grid.remove")}
                          disabled={disabled}
                          onClick={item.onDelete}
                        >
                          <Trash2 strokeWidth={1.8} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                  {expanded && (
                    <tr aria-expanded>
                      <td colSpan={span} className="px-4 pt-1 pb-4">
                        <div className="grid gap-x-4 gap-y-3 rounded-lg border border-border p-3 sm:grid-cols-2 lg:grid-cols-4">
                          {detail.map((def) => (
                            <div
                              key={def.key}
                              className={cn(
                                "flex min-w-0 flex-col gap-1 text-xs text-muted-foreground",
                                collapsed.has(def.key) && "xl:hidden",
                              )}
                              title={def.help}
                            >
                              {columnLabel(t, def.key)}
                              <Value item={item} def={def} stacked={false} disabled={disabled} f={f} t={t} />
                            </div>
                          ))}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-2 text-sm">
          <span className="text-muted-foreground">
            {t("grid.range", {
              from: f.number(start + 1, 0),
              to: f.number(Math.min(start + PAGE_SIZE, items.length), 0),
              total: f.number(items.length, 0),
            })}
          </span>
          <Button variant="outline" size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
            {t("grid.previous")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={current >= pages - 1}
            onClick={() => setPage(current + 1)}
          >
            {t("grid.next")}
          </Button>
        </div>
      )}
    </div>
  );
}

function firstKind(items: GridItem[], key: string): string {
  return items[0]?.engine.columns.find((c) => c.key === key)?.kind ?? "text";
}

function Value({
  item,
  def,
  stacked,
  disabled,
  f,
  t,
}: {
  item: GridItem;
  def: ColumnDef;
  stacked: boolean;
  disabled: boolean;
  f: ReturnType<typeof useFormat>;
  t: ReturnType<typeof useTranslations>;
}) {
  const numeric = NUMERIC.has(def.kind);
  if (def.calculated || def.readOnly) {
    const value = item.computed[def.key];
    return (
      <span
        title={value ?? undefined}
        className={cn(
          "block truncate px-2",
          stacked ? "py-0.5 text-xs" : "py-1.5",
          numeric ? "figure text-right" : "text-muted-foreground",
          def.key === "TTC" || def.key === "PCA bilan" ? "font-semibold text-ink" : numeric && "text-ink-2",
        )}
      >
        {def.kind === "money"
          ? f.number(value)
          : def.key === "Source"
            ? localizeSource(t, value)
            : (value ?? "—")}
      </span>
    );
  }
  return (
    <Input
      aria-label={columnLabel(t, def.key)}
      className={cn(
        "px-2 text-[13px]",
        stacked ? "h-6 text-xs" : "h-8",
        numeric && "figure text-right",
        def.key === "Client" && "font-medium",
      )}
      disabled={disabled}
      value={item.row[def.key] ?? ""}
      placeholder={def.kind === "date" ? t("closing.grid.datePlaceholder") : def.placeholder}
      onChange={(e) => item.onEdit(def.key, e.target.value)}
    />
  );
}
