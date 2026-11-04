"use client";
import { Calendar, CheckCircle2, CircleAlert, History, Sparkles, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/i18n/use-format";
import type { IsoDate } from "@/lib/core/dates";
import type { Format } from "@/lib/core/format";
import { cn } from "@/lib/utils";
import { parseFrDate, type RowVisual } from "./row-state";
import { DEFAULT_RULE_DAYS } from "./rules";
import type { OverdueRow } from "./types";

/** Montant avec sa devise (« 1 234,50 € », « 1 234,50 USD »). */
export function money(value: string, currency: string, f: Format): string {
  return currency === "EUR" ? f.money(value) : `${f.number(value)} ${currency}`;
}

export type RowDraft = { date: IsoDate; origin: "manual" | "rule"; ruleDays: number | null };

function DateCell({
  value,
  label,
  visual,
  onCommit,
}: {
  value: IsoDate;
  label: string;
  visual: RowVisual;
  onCommit: (date: IsoDate) => void;
}) {
  const t = useTranslations("overdue");
  const f = useFormat();
  const [text, setText] = useState(f.date(value));
  const picker = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `f` est recréé à chaque rendu ; seul `value` ou la langue réinitialise la saisie.
  useEffect(() => setText(f.date(value)), [value, f.lang]);
  function commit() {
    // La saisie « jj/mm/aaaa » est acceptée dans les deux langues ; l'affichage est identique.
    const parsed = parseFrDate(text);
    if (parsed && parsed !== value) onCommit(parsed);
    else setText(f.date(value));
  }
  const level = visual.alertLevel;
  const alertText = visual.alert ? t("grid.alertPast") : t("grid.alertFallback");
  return (
    <div className="flex items-center justify-end gap-1">
      {level && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={alertText}
                className={cn(
                  "inline-flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  level === "danger" ? "text-destructive" : "text-warning",
                )}
              />
            }
          >
            {level === "danger" ? <CircleAlert className="size-4" /> : <TriangleAlert className="size-4" />}
          </TooltipTrigger>
          <TooltipContent side="left">{alertText}</TooltipContent>
        </Tooltip>
      )}
      <div className="relative">
        <Input
          aria-label={label}
          inputMode="numeric"
          placeholder={t("grid.datePlaceholder")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setText(f.date(value));
          }}
          className={cn(
            "figure h-8 w-[8.75rem] pr-8 text-right text-[13px]",
            level === "danger" && "border-destructive/50 bg-danger-tint text-destructive",
            level === "warning" && "border-warning/50 bg-warning-tint text-warning",
          )}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("grid.calendar", { label })}
          className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
          onClick={() => picker.current?.showPicker?.()}
        >
          <Calendar className="size-3.5" />
        </Button>
        <input
          ref={picker}
          type="date"
          tabIndex={-1}
          aria-hidden
          value={value}
          onChange={(e) => e.target.value && onCommit(e.target.value)}
          className="pointer-events-none absolute right-0 bottom-0 size-0 opacity-0"
        />
      </div>
    </div>
  );
}

export function StatusBadge({ treatment }: { treatment: OverdueRow["treatment"] }) {
  const t = useTranslations("overdue");
  return treatment === "Traité" ? (
    <Badge variant="success">
      <CheckCircle2 />
      {t("status.processed")}
    </Badge>
  ) : (
    <Badge variant="brand">{t("status.todo")}</Badge>
  );
}

export function OverdueTable({
  rows,
  drafts,
  visuals,
  selected,
  onToggle,
  onToggleAll,
  onDate,
  onHistory,
}: {
  rows: OverdueRow[];
  drafts: Record<string, RowDraft>;
  visuals: Record<string, RowVisual>;
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onDate: (row: OverdueRow, date: IsoDate) => void;
  onHistory: (row: OverdueRow) => void;
}) {
  const t = useTranslations("overdue");
  const f = useFormat();
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.invoiceId));
  const someSelected = rows.some((r) => selected.has(r.invoiceId));
  return (
    <div className="glass overflow-hidden">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10 pl-4">
              <Checkbox
                aria-label={t("grid.selectAll")}
                checked={allSelected}
                indeterminate={!allSelected && someSelected}
                onCheckedChange={(checked) => onToggleAll(checked === true)}
              />
            </TableHead>
            <TableHead>{t("grid.invoice")}</TableHead>
            <TableHead>{t("grid.customer")}</TableHead>
            <TableHead className="text-right">
              {t("grid.dueDate")}
              <span className="block text-[11px] font-normal">{t("grid.daysLate")}</span>
            </TableHead>
            <TableHead className="text-right">{t("grid.balance")}</TableHead>
            <TableHead className="text-right">
              {t("grid.expected")}
              <span className="block text-[11px] font-normal text-muted-foreground">
                {t("grid.suggested", { days: DEFAULT_RULE_DAYS })}
              </span>
            </TableHead>
            <TableHead>{t("grid.status")}</TableHead>
            <TableHead className="w-10 pr-4">
              <span className="sr-only">{t("grid.history")}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const visual = visuals[row.invoiceId];
            const draft = drafts[row.invoiceId];
            const isSelected = selected.has(row.invoiceId);
            return (
              <TableRow
                key={row.invoiceId}
                data-state={isSelected ? "selected" : undefined}
                data-ring={visual.ring || undefined}
                data-alert={visual.alertLevel ?? undefined}
                className={cn(
                  "group/row",
                  isSelected && "bg-brand-tint/50",
                  // Règlement espéré ce mois-ci : contour discret (l'icône et le texte restent l'information).
                  visual.ring && "outline-[1.5px] -outline-offset-[1.5px] outline-success/60",
                )}
              >
                <TableCell className={cn("pl-4", row.isNew && "shadow-[inset_3px_0_0_var(--brand)]")}>
                  <Checkbox
                    aria-label={t("grid.selectRow", { number: row.invoiceNumber })}
                    checked={isSelected}
                    onCheckedChange={() => onToggle(row.invoiceId)}
                  />
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <span className="figure text-[13px] font-medium text-ink">{row.invoiceNumber}</span>
                    {row.isNew && (
                      <Badge variant="ink">
                        <Sparkles />
                        {t("grid.isNew")}
                      </Badge>
                    )}
                  </div>
                </TableCell>
                <TableCell title={row.customer}>
                  <span className="line-clamp-2">{row.customer}</span>
                </TableCell>
                <TableCell className="text-right">
                  <span className="figure block text-[13px]">{f.date(row.dueDate)}</span>
                  <span className="figure block text-[11px] text-muted-foreground">
                    {t("grid.days", { count: row.daysPastDue })}
                  </span>
                </TableCell>
                <TableCell className="figure text-right text-[13px]">
                  {money(row.remaining, row.currency, f)}
                </TableCell>
                <TableCell className="text-right">
                  <DateCell
                    value={draft?.date ?? row.expectedDate}
                    label={t("grid.expectedOf", { number: row.invoiceNumber })}
                    visual={visual}
                    onCommit={(date) => onDate(row, date)}
                  />
                  {draft && (
                    <span className="mt-0.5 block text-[11px] text-brand-text">{t("grid.modified")}</span>
                  )}
                </TableCell>
                <TableCell>
                  <StatusBadge treatment={row.treatment} />
                </TableCell>
                <TableCell className="pr-4">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("grid.historyOf", { number: row.invoiceNumber })}
                    onClick={() => onHistory(row)}
                  >
                    <History className="size-4" />
                  </Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
