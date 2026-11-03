"use client";

import { GitMerge, UserPlus } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { addAliasAction, createCustomerAction, mergeCustomersAction } from "../actions";
import type { ClientsState, CustomerSummary } from "../core/types";
import { FIELD } from "./shared";

/** Rapprochement : fusion des doublons probables et rattachement des clients du MRR sans fiche. */
export function CleanupPanel({
  state,
  canEdit,
  onState,
  onOpen,
}: {
  state: ClientsState;
  canEdit: boolean;
  onState: (state: ClientsState) => void;
  onOpen: (id: string) => void;
}) {
  const t = useTranslations("clients.cleanup");
  const tc = useTranslations("clients");
  const byId = new Map(state.customers.map((c) => [c.id, c]));
  const [keep, setKeep] = useState<Record<number, string>>({});
  const [merge, setMerge] = useState<{ from: CustomerSummary; into: CustomerSummary } | null>(null);
  const [busy, setBusy] = useState(false);
  const [attachTo, setAttachTo] = useState<Record<string, string>>({});

  async function doMerge() {
    if (!merge) return;
    setBusy(true);
    const result = await mergeCustomersAction(merge.from.id, merge.into.id);
    setBusy(false);
    setMerge(null);
    if (!result.ok) return void toast.error(result.error);
    toast.success(t("duplicates.merged"));
    onState(result.data);
  }

  async function create(name: string) {
    setBusy(true);
    const result = await createCustomerAction({
      name,
      status: "active",
      billableCustomerId: null,
      country: null,
      shortCode: null,
      groupName: null,
      currency: "EUR",
      vatRate: null,
      vatRegime: null,
      paymentDelayDays: null,
      pennylaneCustomerId: null,
      notes: null,
    });
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    toast.success(t("unmatched.createdFrom", { name }));
    onState(result.data.state);
  }

  async function attach(name: string) {
    const target = attachTo[name];
    if (!target) return;
    setBusy(true);
    const result = await addAliasAction(target, name);
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    toast.success(t("unmatched.attached", { name }));
    onState(result.data);
  }

  return (
    <div className="space-y-6">
      <section className="glass space-y-3 p-4">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("duplicates.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("duplicates.description")}</p>
        </div>
        {state.duplicates.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("duplicates.none")}</p>
        )}
        {state.duplicates.map((group, index) => {
          const members = group.map((id) => byId.get(id)).filter((c): c is CustomerSummary => !!c);
          const keepId = keep[index] ?? members[0]?.id;
          const kept = members.find((m) => m.id === keepId);
          return (
            <div key={group.join("|")} className="space-y-2 rounded-md border border-border/60 p-3">
              {members.map((member) => (
                <div key={member.id} className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={`keep-${index}`}
                      checked={member.id === keepId}
                      disabled={!canEdit}
                      onChange={() => setKeep((prev) => ({ ...prev, [index]: member.id }))}
                    />
                    <button
                      type="button"
                      className="font-medium text-ink hover:underline"
                      onClick={() => onOpen(member.id)}
                    >
                      {member.name}
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {member.mrrLines + member.psLines} · {member.aliasNames.length}
                    </span>
                    {member.id === keepId && <Badge variant="brand">{t("duplicates.keep")}</Badge>}
                  </label>
                  {canEdit && kept && member.id !== keepId && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setMerge({ from: member, into: kept })}
                    >
                      <GitMerge aria-hidden /> {t("duplicates.mergeInto", { name: kept.name })}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </section>

      <section className="glass space-y-3 p-4">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("unmatched.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("unmatched.description")}</p>
        </div>
        {state.unmatchedMrrClients.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("unmatched.none")}</p>
        )}
        {state.unmatchedMrrClients.map((name) => (
          <div
            key={name}
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 p-2"
          >
            <span className="text-sm font-medium text-ink">{name}</span>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void create(name)}>
                  <UserPlus aria-hidden /> {t("unmatched.create")}
                </Button>
                <select
                  className={`${FIELD} w-56`}
                  aria-label={t("unmatched.attachPlaceholder")}
                  value={attachTo[name] ?? ""}
                  onChange={(e) => setAttachTo((prev) => ({ ...prev, [name]: e.target.value }))}
                >
                  <option value="">{t("unmatched.attachPlaceholder")}</option>
                  {state.customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !attachTo[name]}
                  onClick={() => void attach(name)}
                >
                  {t("unmatched.attach")}
                </Button>
              </div>
            )}
          </div>
        ))}
      </section>

      <AlertDialog open={merge !== null} onOpenChange={(open) => !open && setMerge(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("duplicates.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("duplicates.confirmBody", { from: merge?.from.name ?? "", into: merge?.into.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tc("sheet.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void doMerge()}>{t("duplicates.confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
