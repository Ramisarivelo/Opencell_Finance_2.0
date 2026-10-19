"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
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
import type { PsRow, VersionData } from "../engine/model";
import { LockedMark, ProjectText, useMrrFormat } from "./format";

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
  const t = useTranslations("mrr");
  const { f, eur } = useMrrFormat();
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
          <h2 className="font-heading text-base font-semibold text-ink">{t("ps.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("ps.hint")}</p>
        </div>
        <Button variant="outline" onClick={() => setEditing(blank)} disabled={!editable || busy}>
          <Plus aria-hidden /> {t("ps.add")}
        </Button>
      </div>
      <div className="overflow-x-auto">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow>
              <TableHead>{t("ps.client")}</TableHead>
              <TableHead>{t("ps.project")}</TableHead>
              <TableHead>{t("ps.product")}</TableHead>
              <TableHead>{t("ps.month")}</TableHead>
              <TableHead className="text-right">{t("ps.amountExVat")}</TableHead>
              <TableHead className="w-44 text-right">
                <span className="sr-only">{t("ps.actions")}</span>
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
                <TableCell className="whitespace-nowrap">{f.month(p.month)}</TableCell>
                <TableCell className="figure text-right">{eur(p.amount)}</TableCell>
                <TableCell className="text-right">
                  {p.month <= data.closingMonth ? (
                    <LockedMark>{t("shared.actualLocked")}</LockedMark>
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
                        <Pencil aria-hidden /> {t("shared.edit")}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        disabled={!editable || busy}
                        onClick={() => setRemoving(p)}
                      >
                        <Trash2 aria-hidden /> {t("shared.delete")}
                      </Button>
                    </span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                  {t("ps.empty")}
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
                {editing.id ? t("ps.dialog.editTitle") : t("ps.add")}
              </DialogTitle>
              <DialogDescription>{t("ps.dialog.description")}</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3">
              {(["client", "projectCode", "projectName", "product"] as const).map((key) => (
                <div key={key} className="space-y-1">
                  <label htmlFor={`mrr-ps-${key}`} className="text-xs font-medium text-ink-2">
                    {t(`ps.dialog.fields.${key}`)}
                  </label>
                  <Input
                    id={`mrr-ps-${key}`}
                    value={editing[key] ?? ""}
                    onChange={(e) => setEditing({ ...editing, [key]: e.target.value })}
                  />
                </div>
              ))}
              <label className="space-y-1 text-xs font-medium text-ink-2">
                {t("ps.month")}
                <select
                  className={field}
                  value={editing.month}
                  onChange={(e) => setEditing({ ...editing, month: e.target.value })}
                >
                  {forecast.map((m) => (
                    <option key={m} value={m}>
                      {f.month(m, true)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="space-y-1">
                <label htmlFor="mrr-ps-amount" className="text-xs font-medium text-ink-2">
                  {t("ps.dialog.amountLabel")}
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
                {t("ps.dialog.vat")}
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
                  <option value="">{t("ps.dialog.vatToComplete")}</option>
                  <option value="0">{f.percent(0, 0)}</option>
                  <option value="20">{f.percent(0.2, 0)}</option>
                </select>
              </label>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditing(null)} disabled={busy}>
                {t("shared.cancel")}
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
                {t("shared.save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("ps.remove.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {removing && `${removing.client} · ${f.month(removing.month, true)} · ${eur(removing.amount)}`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("shared.keep")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={async () => {
                if (removing) await onDelete(removing);
                setRemoving(null);
              }}
            >
              {t("shared.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
