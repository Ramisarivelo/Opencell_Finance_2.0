"use client";

import { GitMerge, UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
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
import {
  addAliasAction,
  createEndCustomerAction,
  mergeBillablesAction,
  mergeEndCustomersAction,
} from "../actions";
import type { ClientsState, Role } from "../core/types";
import { FIELD, useActionRunner } from "./shared";

type Member = { id: string; name: string; meta: string };

const PAGE = 50;

/** Groupes de fiches au nom proche : on choisit celle à conserver, les autres s'y fusionnent. */
function DuplicateSection({
  party,
  groups,
  members,
  canEdit,
  onOpen,
  onState,
}: {
  party: Role;
  groups: string[][];
  members: Map<string, Member>;
  canEdit: boolean;
  onOpen: (id: string) => void;
  onState: (state: ClientsState) => void;
}) {
  const t = useTranslations("clients");
  const run = useActionRunner();
  // La fiche à conserver est retenue par groupe (clé = identifiants) : les indices changent après une fusion.
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [merge, setMerge] = useState<{ from: Member; into: Member } | null>(null);
  const [busy, setBusy] = useState(false);

  async function doMerge() {
    if (!merge) return;
    const { from, into } = merge;
    setMerge(null);
    setBusy(true);
    const result = await run(() =>
      party === "end" ? mergeEndCustomersAction(from.id, into.id) : mergeBillablesAction(from.id, into.id),
    );
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("matching.merged", { from: from.name, into: into.name }));
    onState(result.data);
  }

  const visible = groups
    .map((group) => ({
      key: group.join("|"),
      items: group.map((id) => members.get(id)).filter((member): member is Member => member !== undefined),
    }))
    .filter((group) => group.items.length > 1);

  return (
    <section className="glass space-y-3 p-4">
      <div>
        <h2 className="font-heading text-base font-semibold text-ink">{t(`matching.${party}.title`)}</h2>
        <p className="text-xs text-muted-foreground">{t(`matching.${party}.description`)}</p>
      </div>
      {visible.length === 0 && <p className="text-sm text-muted-foreground">{t(`matching.${party}.none`)}</p>}
      {visible.map((group) => {
        const keepId = keep[group.key] ?? group.items[0].id;
        const kept = group.items.find((member) => member.id === keepId) ?? group.items[0];
        return (
          <fieldset key={group.key} className="m-0 space-y-2 rounded-md border border-border/60 p-3">
            <legend className="sr-only">
              {t("matching.groupLegend", { names: group.items.map((m) => m.name).join(", ") })}
            </legend>
            {group.items.map((member) => (
              <div key={member.id} className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {canEdit && (
                    <input
                      type="radio"
                      className="accent-brand"
                      name={`keep-${party}-${group.key}`}
                      aria-label={t("matching.keepAria", { name: member.name })}
                      checked={member.id === kept.id}
                      onChange={() => setKeep((prev) => ({ ...prev, [group.key]: member.id }))}
                    />
                  )}
                  <button
                    type="button"
                    className="font-medium text-ink hover:underline"
                    onClick={() => onOpen(member.id)}
                  >
                    {member.name}
                  </button>
                  <span className="text-xs text-muted-foreground">{member.meta}</span>
                  {canEdit && member.id === kept.id && <Badge variant="brand">{t("matching.keep")}</Badge>}
                </div>
                {canEdit && member.id !== kept.id && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setMerge({ from: member, into: kept })}
                  >
                    <GitMerge aria-hidden /> {t("matching.mergeInto", { name: kept.name })}
                  </Button>
                )}
              </div>
            ))}
          </fieldset>
        );
      })}

      <AlertDialog open={merge !== null} onOpenChange={(open) => !open && setMerge(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("matching.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(`matching.confirmBody_${party}`, {
                from: merge?.from.name ?? "",
                into: merge?.into.name ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void doMerge()}>{t("matching.confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Clients des versions MRR qu'aucun client final ne reconnaît : à créer, ou à rattacher comme alias. */
function UnmatchedSection({
  names,
  ends,
  canEdit,
  onState,
}: {
  names: string[];
  ends: ClientsState["endCustomers"];
  canEdit: boolean;
  onState: (state: ClientsState) => void;
}) {
  const t = useTranslations("clients");
  const run = useActionRunner();
  const [shown, setShown] = useState(PAGE);
  const [attachTo, setAttachTo] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  // Options construites une fois pour toutes les lignes (plusieurs centaines de clients × 50 lignes).
  const options = useMemo(
    () =>
      ends.map((end) => (
        <option key={end.id} value={end.id}>
          {end.name}
        </option>
      )),
    [ends],
  );

  async function create(name: string) {
    setBusy(true);
    const result = await run(() =>
      createEndCustomerAction({
        name,
        status: "active",
        shortCode: null,
        groupName: null,
        country: null,
        billableCustomerId: null,
        notes: null,
      }),
    );
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("matching.unmatched.created", { name }));
    onState(result.data.state);
  }

  async function attach(name: string) {
    const target = attachTo[name];
    if (!target) return;
    setBusy(true);
    const result = await run(() => addAliasAction("end", target, name));
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("matching.unmatched.attached", { name }));
    onState(result.data);
  }

  return (
    <section className="glass space-y-3 p-4">
      <div>
        <h2 className="font-heading text-base font-semibold text-ink">{t("matching.unmatched.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("matching.unmatched.description")}</p>
      </div>
      {names.length === 0 && <p className="text-sm text-muted-foreground">{t("matching.unmatched.none")}</p>}
      {names.slice(0, shown).map((name) => (
        <div
          key={name}
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 p-2"
        >
          <span className="text-sm font-medium text-ink">{name}</span>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void create(name)}>
                <UserPlus aria-hidden /> {t("matching.unmatched.create")}
              </Button>
              <select
                className={`${FIELD} w-56`}
                aria-label={t("matching.unmatched.attachAria", { name })}
                value={attachTo[name] ?? ""}
                onChange={(event) => setAttachTo((prev) => ({ ...prev, [name]: event.target.value }))}
              >
                <option value="">{t("matching.unmatched.attachPlaceholder")}</option>
                {options}
              </select>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !attachTo[name]}
                onClick={() => void attach(name)}
              >
                {t("matching.unmatched.attach")}
              </Button>
            </div>
          )}
        </div>
      ))}
      {names.length > shown && (
        <Button variant="ghost" size="sm" onClick={() => setShown((current) => current + PAGE)}>
          {t("matching.unmatched.more", { count: names.length - shown })}
        </Button>
      )}
    </section>
  );
}

/** Rapprochement : doublons probables (clients finaux, clients facturés) et clients du MRR sans fiche. */
export function MatchingTab({
  state,
  canEdit,
  onOpenEnd,
  onOpenBillable,
  onState,
}: {
  state: ClientsState;
  canEdit: boolean;
  onOpenEnd: (id: string) => void;
  onOpenBillable: (id: string) => void;
  onState: (state: ClientsState) => void;
}) {
  const t = useTranslations("clients");

  const endMembers = useMemo(
    () =>
      new Map<string, Member>(
        state.endCustomers.map((end) => [
          end.id,
          {
            id: end.id,
            name: end.name,
            meta: t("matching.endMeta", {
              mrr: end.mrrLines,
              ps: end.psLines,
              aliases: end.aliasNames.length,
            }),
          },
        ]),
      ),
    [state.endCustomers, t],
  );
  const billableMembers = useMemo(
    () =>
      new Map<string, Member>(
        state.billables.map((billable) => [
          billable.id,
          {
            id: billable.id,
            name: billable.name,
            meta: t("matching.billableMeta", {
              lines: billable.lineCount,
              aliases: billable.aliasNames.length,
            }),
          },
        ]),
      ),
    [state.billables, t],
  );

  return (
    <div className="space-y-6">
      <DuplicateSection
        party="end"
        groups={state.duplicates.end}
        members={endMembers}
        canEdit={canEdit}
        onOpen={onOpenEnd}
        onState={onState}
      />
      <DuplicateSection
        party="billable"
        groups={state.duplicates.billable}
        members={billableMembers}
        canEdit={canEdit}
        onOpen={onOpenBillable}
        onState={onState}
      />
      <UnmatchedSection
        names={state.unmatchedMrrClients}
        ends={state.endCustomers}
        canEdit={canEdit}
        onState={onState}
      />
    </div>
  );
}
