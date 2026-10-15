"use client";
import { Calendar, CheckCircle2, CircleAlert, History, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { IsoDate } from "@/lib/core/dates";
import { frDate, frMoney, frNumber } from "@/lib/core/format";
import { cn } from "@/lib/utils";
import { parseFrDate, type RowVisual } from "./row-state";
import type { OverdueRow } from "./types";

/** Montant avec sa devise (« 1 234,50 € », « 1 234,50 USD »). */
export function money(value: string, currency: string): string {
  return currency === "EUR" ? frMoney(value) : `${frNumber(value)} ${currency}`;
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
  const [text, setText] = useState(frDate(value));
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => setText(frDate(value)), [value]);
  function commit() {
    const parsed = parseFrDate(text);
    if (parsed && parsed !== value) onCommit(parsed);
    else setText(frDate(value));
  }
  const level = visual.alertLevel;
  return (
    <div className="flex items-center justify-end gap-1">
      {level && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={visual.alertMessage ?? "Alerte"}
                className={cn(
                  "inline-flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  level === "danger" ? "text-destructive" : "text-warning",
                )}
              />
            }
          >
            {level === "danger" ? <CircleAlert className="size-4" /> : <TriangleAlert className="size-4" />}
          </TooltipTrigger>
          <TooltipContent side="left">{visual.alertMessage}</TooltipContent>
        </Tooltip>
      )}
      <div className="relative">
        <Input
          aria-label={label}
          inputMode="numeric"
          placeholder="jj/mm/aaaa"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") setText(frDate(value));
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
          aria-label={`Choisir la date dans le calendrier, ${label}`}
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
  return treatment === "Traité" ? (
    <Badge variant="success">
      <CheckCircle2 />
      Traité
    </Badge>
  ) : (
    <Badge variant="brand">À traiter</Badge>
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
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.invoiceId));
  const someSelected = rows.some((r) => selected.has(r.invoiceId));
  return (
    <div className="glass overflow-hidden">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-10 pl-4">
              <Checkbox
                aria-label="Sélectionner toutes les factures affichées"
                checked={allSelected}
                indeterminate={!allSelected && someSelected}
                onCheckedChange={(checked) => onToggleAll(checked === true)}
              />
            </TableHead>
            <TableHead>Facture</TableHead>
            <TableHead>Client</TableHead>
            <TableHead>Échéance</TableHead>
            <TableHead className="text-right">Retard</TableHead>
            <TableHead className="text-right">Solde restant</TableHead>
            <TableHead className="text-right">Paiement attendu</TableHead>
            <TableHead>Statut</TableHead>
            <TableHead className="w-10 pr-4">
              <span className="sr-only">Historique</span>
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
                    aria-label={`Sélectionner la facture ${row.invoiceNumber}`}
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
                        Nouvelle
                      </Badge>
                    )}
                  </div>
                </TableCell>
                <TableCell className="max-w-56 truncate" title={row.customer}>
                  {row.customer}
                </TableCell>
                <TableCell className="figure text-[13px] whitespace-nowrap">{frDate(row.dueDate)}</TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <span className="figure text-[13px]">{row.daysPastDue} j</span>
                </TableCell>
                <TableCell className="figure text-right text-[13px] whitespace-nowrap">
                  {money(row.remaining, row.currency)}
                </TableCell>
                <TableCell className="text-right">
                  <DateCell
                    value={draft?.date ?? row.expectedDate}
                    label={`Paiement attendu, facture ${row.invoiceNumber}`}
                    visual={visual}
                    onCommit={(date) => onDate(row, date)}
                  />
                  {row.treatment === "À traiter" && !draft && (
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      suggérée : échéance + 60 j
                    </span>
                  )}
                  {draft && (
                    <span className="mt-0.5 block text-[11px] text-brand-text">modifiée, à valider</span>
                  )}
                </TableCell>
                <TableCell>
                  <StatusBadge treatment={row.treatment} />
                </TableCell>
                <TableCell className="pr-4">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Historique de la facture ${row.invoiceNumber}`}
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
