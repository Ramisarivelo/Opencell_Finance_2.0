"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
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
import { addMonths, monthRange } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import type { PsRow, VersionData } from "../engine/model";
import { eur, LockedMark, ProjectText } from "./format";

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

export type PsInput = {
  id?: string;
  client: string;
  projectCode: string;
  projectName: string | null;
  product: string;
  month: string;
  amount: string;
  vatPercent: "0" | "20" | null;
};

/** Professional Services du scénario : montant HT par client / projet / produit / mois. */
export function PsView({
  data,
  rows,
  editable,
  busy,
  onSave,
  onDelete,
}: {
  data: VersionData;
  rows: PsRow[];
  editable: boolean;
  busy: boolean;
  onSave: (input: PsInput) => Promise<boolean>;
  onDelete: (row: PsRow) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<PsInput | null>(null);
  const [removing, setRemoving] = useState<PsRow | null>(null);
  const forecast = monthRange(addMonths(data.closingMonth, 1), data.horizon.end);
  const blank: PsInput = {
    client: "",
    projectCode: "",
    projectName: null,
    product: "",
    month: forecast[0] ?? data.horizon.end,
    amount: "",
    vatPercent: null,
  };
  return (
    <section className="glass p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">Professional Services</h2>
          <p className="text-xs text-muted-foreground">
            Prestations non récurrentes (montants HT). Les mois réels viennent des factures et restent
            verrouillés.
          </p>
        </div>
        <Button variant="outline" onClick={() => setEditing(blank)} disabled={!editable || busy}>
          <Plus aria-hidden /> Ajouter une prestation
        </Button>
      </div>
      <div className="overflow-x-auto">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Projet</TableHead>
              <TableHead>Produit</TableHead>
              <TableHead>Mois</TableHead>
              <TableHead className="text-right">Montant HT</TableHead>
              <TableHead className="w-44 text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="font-medium text-ink">{p.client}</TableCell>
                <TableCell className="text-xs">
                  <ProjectText code={p.projectCode} name={p.projectName} />
                </TableCell>
                <TableCell className="text-xs text-ink-2">{p.product ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">{frMonth(p.month)}</TableCell>
                <TableCell className="figure text-right">{eur(p.amount)}</TableCell>
                <TableCell className="text-right">
                  {p.month <= data.closingMonth ? (
                    <LockedMark>Réel verrouillé</LockedMark>
                  ) : (
                    <span className="inline-flex gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={!editable || busy}
                        onClick={() =>
                          setEditing({
                            id: p.id,
                            client: p.client,
                            projectCode: p.projectCode ?? "",
                            projectName: p.projectName ?? null,
                            product: p.product ?? "",
                            month: p.month,
                            amount: p.amount.replace(/\.00$/, ""),
                            vatPercent: p.vatPercent,
                          })
                        }
                      >
                        <Pencil aria-hidden /> Modifier
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        disabled={!editable || busy}
                        onClick={() => setRemoving(p)}
                      >
                        <Trash2 aria-hidden /> Supprimer
                      </Button>
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                  Aucune prestation dans ce scénario.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {editing && (
        <Dialog open onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle className="font-heading text-lg font-semibold text-ink">
                {editing.id ? "Modifier la prestation" : "Ajouter une prestation"}
              </DialogTitle>
              <DialogDescription>Montant hors taxes, sur un mois de prévision.</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  ["client", "Client *"],
                  ["projectCode", "Code projet *"],
                  ["projectName", "Nom du projet"],
                  ["product", "Produit *"],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="space-y-1">
                  <label htmlFor={`mrr-ps-${key}`} className="text-xs font-medium text-ink-2">
                    {label}
                  </label>
                  <Input
                    id={`mrr-ps-${key}`}
                    value={editing[key] ?? ""}
                    onChange={(e) => setEditing({ ...editing, [key]: e.target.value })}
                  />
                </div>
              ))}
              <label className="space-y-1 text-xs font-medium text-ink-2">
                Mois
                <select
                  className={field}
                  value={editing.month}
                  onChange={(e) => setEditing({ ...editing, month: e.target.value })}
                >
                  {forecast.map((m) => (
                    <option key={m} value={m}>
                      {frMonth(m, true)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="space-y-1">
                <label htmlFor="mrr-ps-amount" className="text-xs font-medium text-ink-2">
                  Montant HT (€)
                </label>
                <Input
                  id="mrr-ps-amount"
                  inputMode="decimal"
                  className="figure text-right"
                  value={editing.amount}
                  onChange={(e) => setEditing({ ...editing, amount: e.target.value.replace(",", ".") })}
                />
              </div>
              <label className="space-y-1 text-xs font-medium text-ink-2">
                TVA
                <select
                  className={field}
                  value={editing.vatPercent ?? ""}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      vatPercent: e.target.value === "" ? null : (e.target.value as "0" | "20"),
                    })
                  }
                >
                  <option value="">À compléter</option>
                  <option value="0">0 %</option>
                  <option value="20">20 %</option>
                </select>
              </label>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditing(null)} disabled={busy}>
                Annuler
              </Button>
              <Button
                disabled={
                  busy ||
                  !editing.client.trim() ||
                  !editing.projectCode.trim() ||
                  !editing.product.trim() ||
                  !/^-?\d+(\.\d{1,2})?$/.test(editing.amount.trim())
                }
                onClick={async () => {
                  if (await onSave({ ...editing, projectName: editing.projectName?.trim() || null }))
                    setEditing(null);
                }}
              >
                Enregistrer
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer cette prestation ?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing && `${removing.client} · ${frMonth(removing.month, true)} · ${eur(removing.amount)}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Conserver</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={async () => {
                if (removing) await onDelete(removing);
                setRemoving(null);
              }}
            >
              Supprimer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
