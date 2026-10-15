"use client";

import { Archive, Copy, FilePlus2, GitBranchPlus, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { frDate, frMonth } from "@/lib/core/format";
import { VERSION_STATUS_LABELS, type VersionStatus } from "../engine/model";
import type { VersionListItem } from "../server/repository";
import { eur } from "./format";

const STATUS_VARIANT: Record<VersionStatus, "warning" | "success" | "secondary"> = {
  DRAFT: "warning",
  VALIDATED: "success",
  ARCHIVED: "secondary",
};

const ORIGIN_LABELS: Record<string, string> = {
  empty: "Vide",
  fact_revenue: "Fact_Revenue",
  import: "Classeur importé",
  copy: "Copie",
  roll_forward: "Report",
};

type Pending = { kind: "delete" | "archive" | "rename"; version: VersionListItem } | null;

/**
 * Liste des versions : regroupées par mois de clôture, avec statut, numéro, auteur, date et
 * indicateurs clés. Actions : ouvrir, nouvelle version à partir de vN, dupliquer, renommer,
 * archiver (version validée) ou supprimer (brouillon uniquement).
 */
export function VersionsView({
  versions,
  busy,
  onOpen,
  onNewVersion,
  onDuplicate,
  onRename,
  onArchive,
  onDelete,
  onCreate,
}: {
  versions: VersionListItem[];
  busy: boolean;
  onOpen: (id: string) => void;
  onNewVersion: (version: VersionListItem) => void;
  onDuplicate: (version: VersionListItem) => void;
  onRename: (version: VersionListItem, label: string) => Promise<boolean>;
  onArchive: (version: VersionListItem) => Promise<boolean>;
  onDelete: (version: VersionListItem) => Promise<boolean>;
  onCreate: () => void;
}) {
  const [pending, setPending] = useState<Pending>(null);
  const [label, setLabel] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const visible = versions.filter((v) => showArchived || v.status !== "ARCHIVED");
  const archivedCount = versions.length - versions.filter((v) => v.status !== "ARCHIVED").length;

  if (versions.length === 0)
    return (
      <div className="glass flex flex-col items-center gap-3 p-12 text-center">
        <FilePlus2 className="size-8 text-brand-text" aria-hidden strokeWidth={1.6} />
        <h2 className="font-heading text-lg font-semibold text-ink">Votre premier MRR</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          Partez d'un MRR vide, des factures Fact_Revenue ou d'un classeur Excel au format de la Base de
          facturation. Vous pourrez ensuite créer autant de versions que nécessaire.
        </p>
        <Button variant="outline" onClick={onCreate}>
          Choisir un point de départ
        </Button>
      </div>
    );

  const months = [...new Set(visible.map((v) => v.closingMonth))];

  return (
    <section className="glass p-4" aria-labelledby="versions-title">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="versions-title" className="font-heading text-base font-semibold text-ink">
            Versions du MRR
          </h2>
          <p className="text-xs text-muted-foreground">
            Un brouillon se modifie librement ; une version validée est figée (on la fait évoluer en créant la
            version suivante).
          </p>
        </div>
        {archivedCount > 0 && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="accent-[var(--brand)]"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            Afficher les archivées ({archivedCount})
          </label>
        )}
      </div>
      <div className="overflow-x-auto">
        <Table className="min-w-[860px]">
          <TableHeader>
            <TableRow>
              <TableHead>Version</TableHead>
              <TableHead>Statut</TableHead>
              <TableHead className="text-right">MRR à la clôture</TableHead>
              <TableHead className="text-right">MRR fin d'exercice</TableHead>
              <TableHead>Contenu</TableHead>
              <TableHead>Auteur</TableHead>
              <TableHead>Modifiée</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {months.map((month) => (
              <Fragment key={month}>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableCell
                    colSpan={8}
                    className="py-1.5 text-xs font-semibold tracking-wide text-ink-2 uppercase"
                  >
                    Clôture {frMonth(month, true)}
                  </TableCell>
                </TableRow>
                {visible
                  .filter((v) => v.closingMonth === month)
                  .map((v) => (
                    <TableRow key={v.id}>
                      <TableCell>
                        <button
                          type="button"
                          onClick={() => onOpen(v.id)}
                          className="group/open min-w-0 text-left focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                        >
                          <span className="flex items-center gap-2">
                            <span className="figure text-base font-semibold text-ink group-hover/open:text-brand-text">
                              v{v.number}
                            </span>
                            {v.label && <span className="truncate text-sm text-ink-2">« {v.label} »</span>}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {ORIGIN_LABELS[v.origin] ?? v.origin}
                            {v.parentVersionId ? " · copie d'une version" : ""}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[v.status]}>{VERSION_STATUS_LABELS[v.status]}</Badge>
                      </TableCell>
                      <TableCell className="figure text-right">{eur(v.closingMrr)}</TableCell>
                      <TableCell className="text-right">
                        <span className="figure">{eur(v.yearEndMrr)}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          {frMonth(v.yearEndMonth)}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {v.scenarioCount} scénario{v.scenarioCount > 1 ? "s" : ""} · {v.lineCount} ligne
                        {v.lineCount > 1 ? "s" : ""}
                      </TableCell>
                      <TableCell className="max-w-40 truncate text-xs text-ink-2" title={v.updatedBy}>
                        {v.updatedBy}
                      </TableCell>
                      <TableCell className="text-xs text-ink-2">{frDate(v.updatedAt.slice(0, 10))}</TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Actions de la version v${v.number}`}
                              />
                            }
                          >
                            <MoreHorizontal aria-hidden />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-64">
                            <DropdownMenuItem onClick={() => onOpen(v.id)}>Ouvrir</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => onNewVersion(v)} disabled={busy}>
                              <GitBranchPlus aria-hidden /> Nouvelle version à partir de v{v.number}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => onDuplicate(v)} disabled={busy}>
                              <Copy aria-hidden /> Dupliquer…
                            </DropdownMenuItem>
                            {v.status !== "ARCHIVED" && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setLabel(v.label ?? "");
                                  setPending({ kind: "rename", version: v });
                                }}
                              >
                                <Pencil aria-hidden /> Renommer
                              </DropdownMenuItem>
                            )}
                            {v.status !== "ARCHIVED" && <DropdownMenuSeparator />}
                            {v.status === "VALIDATED" && (
                              <DropdownMenuItem onClick={() => setPending({ kind: "archive", version: v })}>
                                <Archive aria-hidden /> Archiver
                              </DropdownMenuItem>
                            )}
                            {v.status === "DRAFT" && (
                              <DropdownMenuItem
                                className="text-destructive"
                                onClick={() => setPending({ kind: "delete", version: v })}
                              >
                                <Trash2 aria-hidden /> Supprimer le brouillon
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  ))}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </div>

      <Dialog open={pending?.kind === "rename"} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Renommer la version v{pending?.version.number}</DialogTitle>
            <DialogDescription>Un nom libre aide à distinguer les versions d'un même mois.</DialogDescription>
          </DialogHeader>
          <Input
            value={label}
            maxLength={120}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Hypothèses prudentes…"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              Annuler
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                if (pending && (await onRename(pending.version, label))) setPending(null);
              }}
            >
              Enregistrer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={pending?.kind === "delete" || pending?.kind === "archive"}
        onOpenChange={(open) => !open && setPending(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.kind === "delete"
                ? `Supprimer le brouillon v${pending.version.number} ?`
                : `Archiver la version v${pending?.version.number} ?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.kind === "delete"
                ? `Le brouillon de la clôture ${pending ? frMonth(pending.version.closingMonth, true) : ""} sera supprimé avec ses modifications. Cette action est définitive ; le mois est de nouveau libre pour un nouveau MRR.`
                : "La version validée est retirée des listes mais reste consultable (afficher les archivées). Elle n'est jamais supprimée."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction
              className={
                pending?.kind === "delete" ? "bg-destructive text-white hover:bg-destructive/90" : undefined
              }
              onClick={async () => {
                if (!pending) return;
                const ok =
                  pending.kind === "delete"
                    ? await onDelete(pending.version)
                    : await onArchive(pending.version);
                if (ok) setPending(null);
              }}
            >
              {pending?.kind === "delete" ? "Supprimer le brouillon" : "Archiver"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
