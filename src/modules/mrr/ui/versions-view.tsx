"use client";

import { Archive, Copy, FilePlus2, GitBranchPlus, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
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
import type { VersionStatus } from "../engine/model";
import type { VersionListItem } from "../server/repository";
import { useMrrFormat } from "./format";

const STATUS_VARIANT: Record<VersionStatus, "warning" | "success" | "secondary"> = {
  DRAFT: "warning",
  VALIDATED: "success",
  ARCHIVED: "secondary",
};

const ORIGINS = ["empty", "fact_revenue", "import", "copy", "roll_forward"];

type Pending = { kind: "delete" | "archive" | "rename"; version: VersionListItem } | null;

/**
 * Liste des versions : regroupées par mois de clôture, avec statut, numéro, auteur, date et
 * indicateurs clés. Actions : ouvrir, nouvelle version à partir de vN, dupliquer, renommer,
 * archiver (version validée) ou supprimer (brouillon uniquement).
 */
export function VersionsView({
  canEdit,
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
  /** Lecteur : consultation seule (ni création, ni nouvelle version, ni renommage, archivage ou suppression). */
  canEdit: boolean;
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
  const t = useTranslations("mrr");
  const { f, eur } = useMrrFormat();
  const [pending, setPending] = useState<Pending>(null);
  const [label, setLabel] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const visible = versions.filter((v) => showArchived || v.status !== "ARCHIVED");
  const archivedCount = versions.length - versions.filter((v) => v.status !== "ARCHIVED").length;

  if (versions.length === 0)
    return (
      <div className="glass flex flex-col items-center gap-3 p-12 text-center">
        <FilePlus2 className="size-8 text-brand-text" aria-hidden strokeWidth={1.6} />
        <h2 className="font-heading text-lg font-semibold text-ink">{t("versions.emptyTitle")}</h2>
        <p className="max-w-md text-sm text-muted-foreground">{t("versions.emptyText")}</p>
        {canEdit && (
          <Button variant="outline" onClick={onCreate}>
            {t("versions.emptyAction")}
          </Button>
        )}
      </div>
    );

  const months = [...new Set(visible.map((v) => v.closingMonth))];

  return (
    <section className="glass p-4" aria-labelledby="versions-title">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="versions-title" className="font-heading text-base font-semibold text-ink">
            {t("versions.title")}
          </h2>
          <p className="text-xs text-muted-foreground">{t("versions.hint")}</p>
        </div>
        {archivedCount > 0 && (
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="accent-[var(--brand)]"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            {t("versions.showArchived", { count: archivedCount })}
          </label>
        )}
      </div>
      <div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("versions.columns.version")}</TableHead>
              <TableHead>{t("versions.columns.status")}</TableHead>
              <TableHead className="text-right">{t("versions.columns.closingMrr")}</TableHead>
              <TableHead className="text-right">{t("versions.columns.yearEndMrr")}</TableHead>
              <TableHead className="hidden xl:table-cell">{t("versions.columns.content")}</TableHead>
              <TableHead>
                {t("versions.columns.modified")}
                <span className="block font-normal">{t("versions.columns.author")}</span>
              </TableHead>
              <TableHead className="w-10">
                <span className="sr-only">{t("versions.columns.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {months.map((month) => (
              <Fragment key={month}>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableCell
                    colSpan={7}
                    className="py-1.5 text-xs font-semibold tracking-wide text-ink-2 uppercase"
                  >
                    {t("shared.closingMonth", { month: f.month(month, true) })}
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
                            {ORIGINS.includes(v.origin) ? t(`versions.origins.${v.origin}`) : v.origin}
                            {v.parentVersionId ? ` · ${t("versions.copyOfVersion")}` : ""}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[v.status]}>{t(`shared.status.${v.status}`)}</Badge>
                      </TableCell>
                      <TableCell className="figure text-right">{eur(v.closingMrr)}</TableCell>
                      <TableCell className="text-right">
                        <span className="figure">{eur(v.yearEndMrr)}</span>
                        <span className="block text-[11px] text-muted-foreground">
                          {f.month(v.yearEndMonth)}
                        </span>
                      </TableCell>
                      <TableCell className="hidden text-xs text-muted-foreground xl:table-cell">
                        {t("versions.content", { scenarios: v.scenarioCount, lines: v.lineCount })}
                      </TableCell>
                      <TableCell className="text-xs text-ink-2">
                        <span className="figure block">{f.date(v.updatedAt.slice(0, 10))}</span>
                        <span className="block max-w-48 truncate text-muted-foreground" title={v.updatedBy}>
                          {v.updatedBy}
                        </span>
                      </TableCell>
                      <TableCell>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("versions.actionsAria", { number: v.number })}
                              />
                            }
                          >
                            <MoreHorizontal aria-hidden />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-64">
                            <DropdownMenuItem onClick={() => onOpen(v.id)}>
                              {t("versions.menu.open")}
                            </DropdownMenuItem>
                            {canEdit && (
                              <DropdownMenuItem onClick={() => onNewVersion(v)} disabled={busy}>
                                <GitBranchPlus aria-hidden />{" "}
                                {t("shared.newVersionFrom", { number: v.number })}
                              </DropdownMenuItem>
                            )}
                            {canEdit && (
                              <DropdownMenuItem onClick={() => onDuplicate(v)} disabled={busy}>
                                <Copy aria-hidden /> {t("shared.duplicate")}
                              </DropdownMenuItem>
                            )}
                            {canEdit && v.status !== "ARCHIVED" && (
                              <DropdownMenuItem
                                onClick={() => {
                                  setLabel(v.label ?? "");
                                  setPending({ kind: "rename", version: v });
                                }}
                              >
                                <Pencil aria-hidden /> {t("versions.menu.rename")}
                              </DropdownMenuItem>
                            )}
                            {canEdit && v.status !== "ARCHIVED" && <DropdownMenuSeparator />}
                            {canEdit && v.status === "VALIDATED" && (
                              <DropdownMenuItem onClick={() => setPending({ kind: "archive", version: v })}>
                                <Archive aria-hidden /> {t("versions.menu.archive")}
                              </DropdownMenuItem>
                            )}
                            {canEdit && v.status === "DRAFT" && (
                              <DropdownMenuItem
                                className="text-destructive"
                                onClick={() => setPending({ kind: "delete", version: v })}
                              >
                                <Trash2 aria-hidden /> {t("shared.deleteDraft")}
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
            <DialogTitle>
              {t("shared.renameVersionTitle", { number: pending?.version.number ?? 0 })}
            </DialogTitle>
            <DialogDescription>{t("shared.renameVersionHint")}</DialogDescription>
          </DialogHeader>
          <Input
            value={label}
            maxLength={120}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("shared.renamePlaceholder")}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              {t("shared.cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                if (pending && (await onRename(pending.version, label))) setPending(null);
              }}
            >
              {t("shared.save")}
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
                ? t("shared.deleteDraftTitle", { number: pending.version.number })
                : t("versions.archiveTitle", { number: pending?.version.number ?? 0 })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending?.kind === "delete"
                ? t("versions.deleteDraftText", {
                    month: pending ? f.month(pending.version.closingMonth, true) : "",
                  })
                : t("versions.archiveText")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("shared.cancel")}</AlertDialogCancel>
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
              {pending?.kind === "delete" ? t("shared.deleteDraft") : t("versions.menu.archive")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
