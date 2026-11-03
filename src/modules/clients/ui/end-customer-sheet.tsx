"use client";

import { ExternalLink, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useFormat } from "@/i18n/use-format";
import {
  createEndCustomerAction,
  deleteEndCustomerAction,
  endCustomerDetail,
  updateEndCustomerAction,
} from "../actions";
import {
  type ClientsState,
  END_STATUSES,
  type EndCustomerDetail,
  type EndCustomerInput,
  type EndCustomerStatus,
} from "../core/types";
import { AliasEditor } from "./alias-editor";
import { LinesGrid } from "./lines-grid";
import { MergeSection } from "./merge-section";
import { FIELD, formatTimestamp, orNull, useActionRunner, useLatest } from "./shared";

type Form = {
  name: string;
  status: EndCustomerStatus;
  shortCode: string;
  groupName: string;
  country: string;
  billableId: string;
  notes: string;
};

const EMPTY: Form = {
  name: "",
  status: "active",
  shortCode: "",
  groupName: "",
  country: "",
  billableId: "",
  notes: "",
};

const toForm = (customer: EndCustomerDetail): Form => ({
  name: customer.name,
  status: customer.status,
  shortCode: customer.shortCode ?? "",
  groupName: customer.groupName ?? "",
  country: customer.country ?? "",
  billableId: customer.billableCustomerId ?? "",
  notes: customer.notes ?? "",
});

const toInput = (form: Form): EndCustomerInput => ({
  name: form.name.trim(),
  status: form.status,
  shortCode: orNull(form.shortCode),
  groupName: orNull(form.groupName),
  country: orNull(form.country),
  billableCustomerId: form.billableId === "" ? null : form.billableId,
  notes: orNull(form.notes),
});

/**
 * Fiche d'un client final : identité, alias, lignes de facturation en place, fusion dans un autre client
 * final et suppression. Le client facturé principal s'applique aux lignes qui n'ont pas le leur.
 */
export function EndCustomerSheet({
  target,
  canEdit,
  state,
  onClose,
  onState,
  onSelect,
  onOpenBillable,
  onChanged,
}: {
  /** Identifiant de la fiche, `"new"` pour une création, `null` = fermée. */
  target: string | null;
  canEdit: boolean;
  state: ClientsState;
  onClose: () => void;
  onState: (state: ClientsState) => void;
  /** Ouvre une fiche (celle qui vient d'être créée). */
  onSelect: (id: string) => void;
  onOpenBillable: (id: string) => void;
  /** Des lignes ont été modifiées en place : le parent actualise ses compteurs. */
  onChanged: () => void;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const run = useActionRunner();
  const tRef = useLatest(t);
  const onCloseRef = useLatest(onClose);
  const [detail, setDetail] = useState<EndCustomerDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isNew = target === "new";
  const loadToken = useRef(0);

  /** Charge la fiche ; `resetForm` écrase aussi la saisie en cours (après un enregistrement). */
  const load = useCallback(
    async (id: string, resetForm: boolean) => {
      const token = ++loadToken.current;
      setLoading(true);
      try {
        const data = await endCustomerDetail(id);
        if (token !== loadToken.current) return;
        if (data === null) {
          toast.error(tRef.current("errors.NOT_FOUND"));
          onCloseRef.current();
          return;
        }
        setDetail(data);
        if (resetForm) setForm(toForm(data));
      } catch (error) {
        if (token !== loadToken.current) return;
        toast.error(
          tRef.current("errors.UNEXPECTED", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      } finally {
        if (token === loadToken.current) setLoading(false);
      }
    },
    [tRef, onCloseRef],
  );

  useEffect(() => {
    if (target === null) return;
    setDetail(null);
    setConfirmDelete(false);
    if (target === "new") {
      loadToken.current++;
      setLoading(false);
      setForm(EMPTY);
      return;
    }
    void load(target, true);
  }, [target, load]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));
  const disabled = !canEdit || busy;
  const dirty = isNew || (detail !== null && JSON.stringify(form) !== JSON.stringify(toForm(detail)));

  const otherEnds = useMemo(
    () =>
      state.endCustomers
        .filter((customer) => customer.id !== detail?.id)
        .map((customer) => ({ id: customer.id, name: customer.name })),
    [state.endCustomers, detail?.id],
  );

  async function save() {
    if (form.name.trim() === "") return;
    setBusy(true);
    try {
      if (isNew) {
        const result = await run(() => createEndCustomerAction(toInput(form)));
        if (!result.ok) return;
        toast.success(t("sheet.end.created", { name: form.name.trim() }));
        onState(result.data.state);
        onSelect(result.data.id);
        return;
      }
      if (!detail) return;
      const result = await run(() => updateEndCustomerAction(detail.id, toInput(form), detail.updatedAt));
      if (!result.ok) return;
      toast.success(t("sheet.saved"));
      onState(result.data.state);
      await load(detail.id, true);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!detail) return;
    setConfirmDelete(false);
    setBusy(true);
    const result = await run(() => deleteEndCustomerAction(detail.id));
    setBusy(false);
    if (!result.ok) return;
    toast.success(t("sheet.end.deleted"));
    onState(result.data);
    onClose();
  }

  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-5xl"
        showCloseButton
      >
        <SheetHeader className="gap-1 border-b pr-12">
          <SheetTitle className="font-heading text-lg font-semibold text-ink">
            {isNew ? t("sheet.end.titleNew") : (detail?.name ?? "…")}
          </SheetTitle>
          <SheetDescription className="text-xs">
            {detail && !isNew
              ? t("sheet.updated", { date: formatTimestamp(detail.updatedAt), user: detail.updatedBy })
              : t("sheet.end.description")}
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-6 p-4">
          {!canEdit && (
            <p className="rounded-md border border-border/60 bg-muted/40 p-2 text-xs text-muted-foreground">
              {t("sheet.readOnly")}
            </p>
          )}
          {loading && !isNew && <p className="text-sm text-muted-foreground">{t("common.loading")}</p>}

          {(isNew || detail) && (
            <>
              {detail && !isNew && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>{t("endCustomers.lines", { mrr: detail.mrrLines, ps: detail.psLines })}</span>
                  {detail.gapLines > 0 && (
                    <Badge variant="warning">{t("endCustomers.gapBadge", { count: detail.gapLines })}</Badge>
                  )}
                  <span className="ml-auto">
                    {t("sheet.createdOn", { date: f.date(detail.createdAt.slice(0, 10)) })}
                  </span>
                </div>
              )}

              <form
                className="grid gap-3 sm:grid-cols-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
                  {t("sheet.end.fields.name")}
                  <Input
                    required
                    disabled={disabled}
                    value={form.name}
                    onChange={(event) => set("name", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.end.fields.status")}
                  <select
                    className={FIELD}
                    disabled={disabled}
                    value={form.status}
                    onChange={(event) => set("status", event.target.value as EndCustomerStatus)}
                  >
                    {END_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {t(`status.${status}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.end.fields.shortCode")}
                  <Input
                    disabled={disabled}
                    className="figure"
                    value={form.shortCode}
                    onChange={(event) => set("shortCode", event.target.value)}
                  />
                  <span className="block font-normal text-muted-foreground">
                    {t("sheet.end.fields.shortCodeHelp")}
                  </span>
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.end.fields.groupName")}
                  <Input
                    disabled={disabled}
                    value={form.groupName}
                    onChange={(event) => set("groupName", event.target.value)}
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("sheet.end.fields.country")}
                  <Input
                    disabled={disabled}
                    value={form.country}
                    onChange={(event) => set("country", event.target.value)}
                  />
                </label>
                <div className="space-y-1 sm:col-span-2">
                  <label className="block space-y-1 text-xs font-medium text-ink-2">
                    {t("sheet.end.fields.billable")}
                    <select
                      className={FIELD}
                      disabled={disabled}
                      value={form.billableId}
                      onChange={(event) => set("billableId", event.target.value)}
                    >
                      <option value="">{t("sheet.end.fields.billableNone")}</option>
                      {state.billables.map((billable) => (
                        <option key={billable.id} value={billable.id}>
                          {billable.name}
                        </option>
                      ))}
                    </select>
                    <span className="block font-normal text-muted-foreground">
                      {t("sheet.end.fields.billableHelp")}
                    </span>
                  </label>
                  {form.billableId !== "" && (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs"
                      onClick={() => onOpenBillable(form.billableId)}
                    >
                      <ExternalLink aria-hidden /> {t("sheet.end.openBillable")}
                    </Button>
                  )}
                </div>
                <label className="space-y-1 text-xs font-medium text-ink-2 sm:col-span-2">
                  {t("sheet.end.fields.notes")}
                  <Textarea
                    rows={2}
                    disabled={disabled}
                    value={form.notes}
                    onChange={(event) => set("notes", event.target.value)}
                  />
                </label>
                {canEdit && (
                  <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                    {!isNew ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        disabled={busy}
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 aria-hidden /> {t("common.delete")}
                      </Button>
                    ) : (
                      <span />
                    )}
                    <Button type="submit" disabled={busy || !dirty || form.name.trim() === ""}>
                      {busy ? t("common.saving") : isNew ? t("sheet.end.create") : t("common.save")}
                    </Button>
                  </div>
                )}
              </form>

              {detail && !isNew && (
                <>
                  <AliasEditor
                    party="end"
                    ownerId={detail.id}
                    aliases={detail.aliases}
                    canEdit={canEdit}
                    onChanged={async (next) => {
                      onState(next);
                      await load(detail.id, false);
                    }}
                  />

                  <section className="space-y-2">
                    <h3 className="font-heading text-sm font-semibold text-ink">
                      {t("sheet.end.linesTitle")}
                    </h3>
                    <p className="text-xs text-muted-foreground">{t("sheet.end.linesHelp")}</p>
                    <LinesGrid
                      key={detail.id}
                      compact
                      canEdit={canEdit}
                      endCustomers={state.endCustomers}
                      billables={state.billables}
                      fixed={{ endCustomerId: detail.id }}
                      onChanged={onChanged}
                    />
                  </section>

                  {canEdit && (
                    <MergeSection
                      party="end"
                      fromId={detail.id}
                      fromName={detail.name}
                      options={otherEnds}
                      onMerged={(next) => {
                        onState(next);
                        onClose();
                      }}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>

        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("sheet.end.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("sheet.end.deleteBody", { name: detail?.name ?? "" })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => void remove()}>{t("common.delete")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
