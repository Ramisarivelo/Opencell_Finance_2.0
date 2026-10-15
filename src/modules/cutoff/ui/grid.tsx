"use client";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { frNumber } from "@/lib/core/format";
import type { CutoffEngine } from "../core/engine";
import type { Row } from "../core/types";

const PAGE_SIZE = 100;

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "danger" | "secondary" }> = {
  valide: { label: "Valide", variant: "success" },
  valide_avertissement: { label: "Avertissement", variant: "warning" },
  invalide: { label: "Invalide", variant: "danger" },
  exclue: { label: "Exclue", variant: "secondary" },
  sans_pca: { label: "Sans PCA", variant: "secondary" },
  vide: { label: "Vide", variant: "secondary" },
};

const NUMERIC = new Set(["money", "rate", "percentage", "integer", "ratio"]);

/** Grille de saisie contrôlée : colonnes de l'écriture, statut par ligne, pagination au-delà de 100 lignes. */
export function CutoffGrid({
  engine,
  rows,
  computed,
  statuses,
  disabled,
  onEdit,
  onDelete,
}: {
  engine: CutoffEngine;
  rows: Row[];
  computed: Row[];
  statuses: readonly string[];
  disabled: boolean;
  onEdit: (index: number, key: string, value: string) => void;
  onDelete: (index: number) => void;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(computed.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const start = current * PAGE_SIZE;
  const visible = computed.slice(start, start + PAGE_SIZE);
  return (
    <div>
      <div className="max-h-[560px] overflow-auto">
        <Table>
          <TableHeader className="sticky top-0 z-10 bg-card">
            <TableRow>
              <TableHead className="w-10">#</TableHead>
              <TableHead>Statut</TableHead>
              {engine.columns.map((c) => (
                <TableHead
                  key={c.key}
                  style={{ minWidth: c.width }}
                  className={`whitespace-nowrap ${NUMERIC.has(c.kind) ? "text-right" : ""}`}
                >
                  {c.label ?? c.key}
                </TableHead>
              ))}
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((row, offset) => {
              const i = start + offset;
              const status = STATUS[statuses[i] ?? "vide"] ?? STATUS.vide;
              return (
                <TableRow key={`${i}-${row.Source ?? ""}`}>
                  <TableCell className="figure text-muted-foreground">{i + 1}</TableCell>
                  <TableCell>
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </TableCell>
                  {engine.columns.map((c) => {
                    const numeric = NUMERIC.has(c.kind);
                    return (
                      <TableCell key={c.key} className="p-1">
                        {c.calculated || c.readOnly ? (
                          <span
                            className={`block px-2 ${numeric ? "figure text-right" : "max-w-56 truncate text-muted-foreground"}`}
                            title={row[c.key] ?? undefined}
                          >
                            {c.kind === "money" ? frNumber(row[c.key]) : (row[c.key] ?? "—")}
                          </span>
                        ) : (
                          <Input
                            aria-label={`${c.label ?? c.key}, ligne ${i + 1}`}
                            style={{ minWidth: c.width }}
                            className={`h-8 ${numeric ? "figure text-right" : ""}`}
                            disabled={disabled}
                            value={rows[i]?.[c.key] ?? ""}
                            placeholder={c.placeholder}
                            onChange={(e) => onEdit(i, c.key, e.target.value)}
                          />
                        )}
                      </TableCell>
                    );
                  })}
                  <TableCell className="p-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Supprimer la ligne ${i + 1}`}
                      disabled={disabled}
                      onClick={() => onDelete(i)}
                    >
                      <Trash2 strokeWidth={1.8} />
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-border px-4 py-2 text-sm">
          <span className="text-muted-foreground">
            Lignes {start + 1} à {Math.min(start + PAGE_SIZE, computed.length)} sur {computed.length}
          </span>
          <Button variant="outline" size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
            Précédent
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={current >= pages - 1}
            onClick={() => setPage(current + 1)}
          >
            Suivant
          </Button>
        </div>
      )}
    </div>
  );
}
