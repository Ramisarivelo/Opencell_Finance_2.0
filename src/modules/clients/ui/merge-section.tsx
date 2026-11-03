"use client";

import { GitMerge } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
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
import { mergeBillablesAction, mergeEndCustomersAction } from "../actions";
import type { ClientsState, Role } from "../core/types";
import { FIELD, useActionRunner } from "./shared";

/** Fusion manuelle d'une fiche dans une autre du même rôle : ses lignes, ses alias et son nom sont repris. */
export function MergeSection({
  party,
  fromId,
  fromName,
  options,
  onMerged,
}: {
  party: Role;
  fromId: string;
  fromName: string;
  /** Les autres fiches du même rôle. */
  options: { id: string; name: string }[];
  onMerged: (state: ClientsState) => void;
}) {
  const t = useTranslations("clients");
  const run = useActionRunner();
  const [intoId, setIntoId] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const target = options.find((option) => option.id === intoId) ?? null;

  async function merge() {
    if (!target) return;
    setConfirm(false);
    setBusy(true);
    const result = await run(() =>
      party === "end" ? mergeEndCustomersAction(fromId, target.id) : mergeBillablesAction(fromId, target.id),
    );
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("merge.done", { from: fromName, into: target.name }));
    onMerged(result.data);
  }

  return (
    <section className="space-y-2">
      <h3 className="font-heading text-sm font-semibold text-ink">{t(`merge.title_${party}`)}</h3>
      <p className="text-xs text-muted-foreground">{t(`merge.help_${party}`)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={`${FIELD} max-w-sm`}
          aria-label={t(`merge.title_${party}`)}
          disabled={busy}
          value={intoId}
          onChange={(event) => setIntoId(event.target.value)}
        >
          <option value="">{t(`merge.placeholder_${party}`)}</option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
        <Button variant="outline" disabled={busy || !target} onClick={() => setConfirm(true)}>
          <GitMerge aria-hidden /> {t("merge.action")}
        </Button>
      </div>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("merge.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("merge.confirmBody", { from: fromName, into: target?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void merge()}>{t("merge.confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
