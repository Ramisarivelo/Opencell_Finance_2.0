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

const DOT: Record<string, string> = {
  valide: "bg-success",
  valide_avertissement: "bg-warning",
  invalide: "bg-destructive",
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
 * Grille de saisie qui tient dans la largeur du cadre : colonnes à largeur proportionnelle,
 * dates superposées, et le reste (compte, raisons, source…) dans un détail repliable par ligne.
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
  const span = columns.length + 2 + (showType ? 1 : 0);

  function cell(item: GridItem, key: string, compact: boolean) {
    const def = item.engine.columns.find((c) => c.key === key);
    if (!def) return null;
    return <Value key={key} item={item} def={def} compact={compact} disabled={disabled} f={f} t={t} />;
  }

  return (
    <div>
      <div className="max-h-[62vh] overflow-y-auto overflow-x-hidden">
        <table className="w-full table-fixed border-collapse text-sm">
          <thead className="sticky top-0 z-10 bg-card text-left text-xs text-muted-foreground">
            <tr className="border-b border-ink/15">
              <th className="w-9 px-2 py-2" />
              {showType && <th className="w-14 px-1 py-2 font-medium">{t("closing.grid.type")}</th>}
              {columns.map((c) => (
                <th
                  key={c.id}
                  style={c.width ? { width: c.width } : undefined}
                  className={cn(
                    "px-1 py-2 font-medium",
                    NUMERIC.has(firstKind(items, c.keys[0])) && "text-right",
                    c.collapseBelow && "hidden xl:table-cell",
                  )}
                >
                  {c.labelKey ? t(c.labelKey) : columnLabel(t, c.keys[0])}
                </th>
              ))}
              <th className="w-[72px] px-1 py-2" />
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => {
              const expanded = open === item.id;
              const status = DOT[item.status] ? item.status : "vide";
              const detail = item.engine.columns.filter((c) => !inGrid.has(c.key) || collapsed.has(c.key));
              return (
                <Fragment key={item.id}>
                  <tr className={cn("border-b border-border align-top", expanded && "bg-muted/40")}>
                    <td className="px-2 pt-3.5">
                      <span
                        role="img"
                        aria-label={t(`grid.statuses.${status}`)}
                        title={t(`grid.statuses.${status}`)}
                        className={cn("block size-2.5 rounded-full", DOT[status] ?? "bg-muted-foreground/40")}
                      />
                    </td>
                    {showType && (
                      <td className="px-1 pt-2.5">
                        <Badge variant={item.type === "AAE" ? "warning" : "brand"}>{item.type}</Badge>
                      </td>
                    )}
                    {columns.map((c) => (
                      <td
                        key={c.id}
                        className={cn("space-y-1 px-1 py-1.5", c.collapseBelow && "hidden xl:table-cell")}
                      >
                        {c.keys.map((key) => cell(item, key, c.keys.length > 1))}
                      </td>
                    ))}
                    <td className="px-1 pt-1.5">
                      <div className="flex justify-end gap-0.5">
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
                          aria-label={t("grid.delete", { line: start + visible.indexOf(item) + 1 })}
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
                    <tr className="border-b border-border bg-muted/40">
                      <td colSpan={span} className="px-4 pb-4 pt-2">
                        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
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
                              <Value item={item} def={def} compact={false} disabled={disabled} f={f} t={t} />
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
  compact,
  disabled,
  f,
  t,
}: {
  item: GridItem;
  def: ColumnDef;
  compact: boolean;
  disabled: boolean;
  f: ReturnType<typeof useFormat>;
  t: ReturnType<typeof useTranslations>;
}) {
  const numeric = NUMERIC.has(def.kind);
  const label = columnLabel(t as never, def.key);
  if (def.calculated || def.readOnly) {
    const value = item.computed[def.key];
    return (
      <span
        title={value ?? undefined}
        className={cn(
          "block truncate px-2 py-1.5",
          numeric ? "figure text-right" : "text-muted-foreground",
          def.key === "TTC" && "font-semibold text-foreground",
        )}
      >
        {def.kind === "money"
          ? f.number(value)
          : def.key === "Source"
            ? localizeSource(t as never, value)
            : (value ?? "—")}
      </span>
    );
  }
  return (
    <Input
      aria-label={`${label} · ${item.type ?? ""} ${item.id}`.replace(/\s+/g, " ").trim()}
      className={cn("h-8 px-2 text-[13px]", numeric && "figure text-right", compact && "h-7 text-xs")}
      disabled={disabled}
      value={item.row[def.key] ?? ""}
      placeholder={def.kind === "date" ? "AAAA-MM-JJ" : def.placeholder}
      onChange={(e) => item.onEdit(def.key, e.target.value)}
    />
  );
}
