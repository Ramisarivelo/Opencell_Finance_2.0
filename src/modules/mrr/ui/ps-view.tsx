"use client";

import { Copy, MoreHorizontal, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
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
import { addMonths, type IsoMonth, monthRange } from "@/lib/core/dates";
import { D, type Dec, ZERO } from "@/lib/core/money";
import { cn } from "@/lib/utils";
import type { PsRow, Scenario, VersionData } from "../engine/model";
import { mergePsCatalog, type PsCatalog, subCategoryOptions, suggestPsCodes } from "../engine/ps-catalog";
import { type PsGridRequest, type PsIdentity, psIdentityKey } from "../engine/ps-grid";
import { CatalogCombobox, type CatalogOption } from "./catalog-combobox";
import { ProjectText, useMrrFormat } from "./format";
import { CURRENT_SCOPE, ScenarioScope, type ScopeChoice, scopeTargets } from "./scenario-scope";

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";
const AMOUNT = /^-?\d+(\.\d{1,2})?$/;

type Group = {
  key: string;
  identity: PsIdentity;
  /** Somme par mois (plusieurs lignes du même mois s'additionnent à l'affichage). */
  cells: Map<IsoMonth, Dec>;
};

type Draft = {
  mode: "create" | "edit" | "duplicate";
  original: PsIdentity | null;
  client: string;
  projectCode: string;
  projectName: string;
  product: string;
  vatPercent: "0" | "20" | null;
  cells: Record<string, string>;
  /** Montants de départ : permet de savoir quelles cellules vidées doivent être supprimées. */
  initial: Record<string, string>;
  fill: { amount: string; from: string; count: string };
};

function groupRows(rows: PsRow[]): Group[] {
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = psIdentityKey(row);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        identity: {
          client: row.client,
          projectCode: row.projectCode ?? "",
          projectName: row.projectName ?? null,
          product: row.product ?? "",
          vatPercent: row.vatPercent,
        },
        cells: new Map(),
      };
      groups.set(key, group);
    }
    group.identity.projectName ||= row.projectName ?? null;
    group.identity.vatPercent ??= row.vatPercent;
    group.cells.set(row.month, (group.cells.get(row.month) ?? ZERO).plus(new D(row.amount)));
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.identity.client.localeCompare(b.identity.client, "fr", { sensitivity: "base" }) ||
      a.identity.projectCode.localeCompare(b.identity.projectCode, "fr", { numeric: true }) ||
      a.identity.product.localeCompare(b.identity.product, "fr", { sensitivity: "base" }),
  );
}

const plain = (value: Dec | undefined) => (value ? value.toFixed(2).replace(/\.00$/, "") : "");

/** Professional Services du scénario : une ligne par client / projet / sous-catégorie, un mois par colonne. */
export function PsView({
  data,
  scenarios,
  scenario,
  rows,
  year,
  editable,
  busy,
  catalog,
  catalogLoading,
  onSave,
}: {
  data: VersionData;
  scenarios: Scenario[];
  scenario: Scenario;
  rows: PsRow[];
  year: number;
  editable: boolean;
  busy: boolean;
  catalog: PsCatalog | null;
  catalogLoading: boolean;
  onSave: (request: PsGridRequest, scenarioIds: string[]) => Promise<boolean>;
}) {
  const t = useTranslations("mrr");
  const { f, int, shortMonth } = useMrrFormat();
  const [scope, setScope] = useState<ScopeChoice>(CURRENT_SCOPE);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<Group | null>(null);
  const [editing, setEditing] = useState<{ key: string; month: IsoMonth; value: string } | null>(null);

  const closing = data.closingMonth;
  const forecast = useMemo(
    () => monthRange(addMonths(closing, 1), data.horizon.end),
    [closing, data.horizon.end],
  );
  const first = `${year}-01` > data.horizon.start ? `${year}-01` : data.horizon.start;
  const last = `${year}-12` < data.horizon.end ? `${year}-12` : data.horizon.end;
  const months = useMemo(() => (first <= last ? monthRange(first, last) : []), [first, last]);
  const groups = useMemo(() => groupRows(rows), [rows]);
  const merged = useMemo(() => mergePsCatalog(catalog, { lines: data.lines, ps: data.ps }), [catalog, data]);
  const targets = scopeTargets(scope, scenario.id, scenarios);
  const canWrite = editable && !busy && targets.length > 0;
  const identityKeyOf = (identity: PsIdentity) => ({
    client: identity.client,
    projectCode: identity.projectCode,
    product: identity.product,
  });

  function openDraft(mode: Draft["mode"], group: Group | null) {
    const cells: Record<string, string> = {};
    if (group) for (const [month, amount] of group.cells) if (month > closing) cells[month] = plain(amount);
    setDraft({
      mode,
      original: mode === "edit" && group ? group.identity : null,
      client: group?.identity.client ?? "",
      projectCode: group?.identity.projectCode ?? "",
      projectName: group?.identity.projectName ?? "",
      product: group?.identity.product ?? "",
      vatPercent: group?.identity.vatPercent ?? null,
      cells,
      initial: mode === "edit" ? { ...cells } : {},
      fill: {
        amount: "",
        from: forecast.find((m) => m.startsWith(`${year}-`)) ?? forecast[0] ?? "",
        count: "3",
      },
    });
  }

  async function commitCell(group: Group, month: IsoMonth, raw: string) {
    setEditing(null);
    const value = raw.trim().replace(",", ".");
    const current = plain(group.cells.get(month));
    if (value === current) return;
    if (value !== "" && !AMOUNT.test(value)) {
      toast.error(t("ps.cell.invalid"));
      return;
    }
    await onSave(
      {
        mode: "save",
        original: identityKeyOf(group.identity),
        identity: group.identity,
        cells: [{ month, amount: value }],
      },
      targets,
    );
  }

  function applyFill() {
    if (!draft) return;
    const amount = draft.fill.amount.trim().replace(",", ".");
    const count = Number(draft.fill.count);
    if (!AMOUNT.test(amount) || !Number.isInteger(count) || count < 1 || !draft.fill.from) return;
    const cells = { ...draft.cells };
    for (const month of monthRange(draft.fill.from, addMonths(draft.fill.from, count - 1))) {
      if (forecast.includes(month)) cells[month] = amount;
    }
    setDraft({ ...draft, cells });
  }

  const draftAmountsValid =
    draft !== null &&
    Object.values(draft.cells).every((value) => value.trim() === "" || AMOUNT.test(value.trim()));
  const draftHasAmount = draft !== null && Object.values(draft.cells).some((value) => value.trim() !== "");
  const draftChanged =
    draft !== null &&
    (draft.mode !== "edit" ||
      draft.original === null ||
      draft.client !== draft.original.client ||
      draft.projectCode !== draft.original.projectCode ||
      (draft.projectName.trim() || null) !== (draft.original.projectName ?? null) ||
      draft.product !== draft.original.product ||
      draft.vatPercent !== draft.original.vatPercent ||
      forecast.some((m) => (draft.cells[m] ?? "").trim() !== (draft.initial[m] ?? "")));

  async function saveDraft() {
    if (!draft) return;
    const cells = forecast
      .filter((m) => (draft.cells[m] ?? "").trim() !== "" || (draft.initial[m] ?? "") !== "")
      .map((month) => ({ month, amount: (draft.cells[month] ?? "").trim() }));
    const ok = await onSave(
      {
        mode: "save",
        original: draft.original ? identityKeyOf(draft.original) : null,
        identity: {
          client: draft.client.trim(),
          projectCode: draft.projectCode.trim(),
          projectName: draft.projectName.trim() || null,
          product: draft.product.trim(),
          vatPercent: draft.vatPercent,
        },
        cells,
      },
      targets,
    );
    if (ok) setDraft(null);
  }

  const clientOptions: CatalogOption[] = merged.clients.map((value) => ({ value }));
  const projectOptions: CatalogOption[] = useMemo(() => {
    if (!draft) return [];
    const ofClient = merged.projects.filter(
      (p) => p.client.toLowerCase() === draft.client.trim().toLowerCase(),
    );
    return (ofClient.length > 0 ? ofClient : merged.projects).map((p) => ({
      value: p.projectCode,
      label: <ProjectText code={p.projectCode} name={p.projectName} />,
      search: `${p.projectName ?? ""} ${p.client}`,
      hint: ofClient.length > 0 ? undefined : p.client,
    }));
  }, [draft, merged.projects]);
  // Sous-catégories déjà facturées, puis la liste par défaut (utile pour un nouveau code sans historique).
  const productOptions: CatalogOption[] = useMemo(
    () =>
      subCategoryOptions(merged.products, "PS").map(({ value, isDefault }) => ({
        value,
        hint: isDefault ? t("ps.dialog.defaultProduct") : undefined,
      })),
    [merged.products, t],
  );
  // Codes PS proposés pour le client choisi : pendant PS d'un projet SU, ou prochain numéro libre.
  const codeSuggestions = useMemo(
    () => (draft && draft.mode !== "edit" ? suggestPsCodes(draft.client, merged.projects) : []),
    [draft, merged.projects],
  );
  const knownProject = draft
    ? merged.projects.find((p) => p.projectCode.toLowerCase() === draft.projectCode.trim().toLowerCase())
    : undefined;

  return (
    <section className="glass p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-heading text-base font-semibold text-ink">{t("ps.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("ps.hint", { year })}</p>
        </div>
        <Button variant="outline" onClick={() => openDraft("create", null)} disabled={!editable || busy}>
          <Plus aria-hidden /> {t("ps.add")}
        </Button>
      </div>
      {editable && scenarios.length > 1 && (
        <div className="mb-3 rounded-lg border border-border/60 bg-card/40 p-3">
          <ScenarioScope
            scenarios={scenarios}
            currentId={scenario.id}
            value={scope}
            onChange={setScope}
            disabled={busy}
          />
        </div>
      )}
      <div className="overflow-hidden rounded-lg border border-[var(--table-line)]">
        {/* Client, projet et sous-catégorie superposés : les douze mois tiennent dans la largeur. */}
        <Table className="table-fixed [&_.figure]:text-[11.5px] [&_td]:px-1.5 [&_th]:px-1.5">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[20%]">
                {t("ps.client")}
                <span className="block font-normal">
                  {t("ps.project")} · {t("ps.subCategory")}
                </span>
              </TableHead>
              {months.map((month) => (
                <TableHead
                  key={month}
                  className={cn("text-right", month <= closing && "text-muted-foreground")}
                >
                  {shortMonth(month)}
                </TableHead>
              ))}
              <TableHead className="w-[7%] text-right">{t("ps.total", { year })}</TableHead>
              <TableHead className="w-10 text-right">
                <span className="sr-only">{t("ps.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group) => {
              const total = months.reduce((acc, month) => acc.plus(group.cells.get(month) ?? ZERO), ZERO);
              return (
                <TableRow key={group.key}>
                  <TableCell>
                    <span className="block truncate font-medium text-ink" title={group.identity.client}>
                      {group.identity.client}
                    </span>
                    <span className="block truncate text-xs text-ink-2">
                      <ProjectText code={group.identity.projectCode} name={group.identity.projectName} />
                      {" · "}
                      {group.identity.product || "—"}
                    </span>
                  </TableCell>
                  {months.map((month) => {
                    const value = group.cells.get(month);
                    const locked = month <= closing;
                    const isEditing = editing?.key === group.key && editing.month === month;
                    return (
                      <TableCell
                        key={month}
                        className={cn(
                          "figure p-0.5 text-right",
                          locked && "bg-muted/40 text-muted-foreground",
                        )}
                        title={locked ? t("shared.actualLocked") : undefined}
                      >
                        {isEditing ? (
                          <input
                            // biome-ignore lint/a11y/noAutofocus: la cellule vient d'être ouverte par l'utilisateur.
                            autoFocus
                            inputMode="decimal"
                            aria-label={`${group.identity.client} · ${f.month(month, true)}`}
                            className="figure h-8 w-full rounded border border-ring bg-[var(--cell-field)] px-1 text-right text-[11.5px] outline-none"
                            value={editing.value}
                            onChange={(e) =>
                              setEditing({ ...editing, value: e.target.value.replace(",", ".") })
                            }
                            onBlur={() => void commitCell(group, month, editing.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.currentTarget.blur();
                              if (e.key === "Escape") setEditing(null);
                            }}
                          />
                        ) : locked || !canWrite ? (
                          <span className="block px-1 py-1">
                            {value && !value.isZero() ? int(value) : "—"}
                          </span>
                        ) : (
                          <button
                            type="button"
                            aria-label={`${group.identity.client} · ${f.month(month, true)} : ${value ? int(value) : "—"}`}
                            className="block h-8 w-full rounded px-1 text-right hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                            onClick={() => setEditing({ key: group.key, month, value: plain(value) })}
                          >
                            {value && !value.isZero() ? int(value) : "—"}
                          </button>
                        )}
                      </TableCell>
                    );
                  })}
                  <TableCell className="figure text-right font-medium text-ink">
                    {total.isZero() ? "—" : int(total)}
                  </TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`${t("ps.actions")} · ${group.identity.client}`}
                          />
                        }
                      >
                        <MoreHorizontal aria-hidden />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuItem
                          disabled={!editable || busy}
                          onClick={() => openDraft("edit", group)}
                        >
                          <Pencil aria-hidden /> {t("shared.edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={!editable || busy}
                          onClick={() => openDraft("duplicate", group)}
                        >
                          <Copy aria-hidden /> {t("ps.duplicate")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          disabled={!canWrite}
                          onClick={() => setRemoving(group)}
                        >
                          <Trash2 aria-hidden /> {t("shared.delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
            {groups.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={months.length + 3}
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {t("ps.empty")}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {draft && (
        <Dialog open onOpenChange={(open) => !open && setDraft(null)}>
          <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="font-heading text-lg font-semibold text-ink">
                {draft.mode === "edit"
                  ? t("ps.dialog.editTitle")
                  : draft.mode === "duplicate"
                    ? t("ps.dialog.duplicateTitle")
                    : t("ps.add")}
              </DialogTitle>
              <DialogDescription>
                {draft.mode === "duplicate"
                  ? t("ps.dialog.duplicateDescription")
                  : t("ps.dialog.description")}
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="mrr-ps-client" className="text-xs font-medium text-ink-2">
                  {t("ps.dialog.fields.client")}
                </label>
                <CatalogCombobox
                  id="mrr-ps-client"
                  value={draft.client}
                  options={clientOptions}
                  loading={catalogLoading}
                  placeholder={t("ps.dialog.pickClient")}
                  onChange={(value) => setDraft({ ...draft, client: value })}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="mrr-ps-project" className="text-xs font-medium text-ink-2">
                  {t("ps.dialog.fields.projectCode")}
                </label>
                <CatalogCombobox
                  id="mrr-ps-project"
                  value={draft.projectCode}
                  options={projectOptions}
                  loading={catalogLoading}
                  placeholder={t("ps.dialog.pickProject")}
                  onChange={(value) => {
                    const project = merged.projects.find(
                      (p) => p.projectCode.toLowerCase() === value.toLowerCase(),
                    );
                    setDraft({
                      ...draft,
                      projectCode: project?.projectCode ?? value,
                      projectName: project ? (project.projectName ?? "") : draft.projectName,
                      client: draft.client || project?.client || "",
                      vatPercent: draft.vatPercent ?? project?.vatPercent ?? null,
                    });
                  }}
                />
                {codeSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] text-muted-foreground">{t("ps.dialog.suggested")}</span>
                    {codeSuggestions.map((s) => (
                      <button
                        key={s.code}
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            projectCode: s.code,
                            projectName: s.projectName ?? draft.projectName,
                          })
                        }
                        title={
                          s.kind === "next"
                            ? t("ps.dialog.suggestedNext")
                            : t("ps.dialog.suggestedCounterpart", { name: s.projectName ?? "—" })
                        }
                        className={cn(
                          "figure rounded-full border px-2 py-0.5 text-[11px] transition-colors hover:border-brand hover:text-brand-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          draft.projectCode.trim().toUpperCase() === s.code.toUpperCase()
                            ? "border-brand text-brand-text"
                            : "border-border text-ink-2",
                        )}
                      >
                        {s.code}
                        {s.kind === "next" && <span className="font-sans"> · {t("ps.dialog.new")}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="space-y-1">
                <label htmlFor="mrr-ps-product" className="text-xs font-medium text-ink-2">
                  {t("ps.dialog.fields.product")}
                </label>
                <CatalogCombobox
                  id="mrr-ps-product"
                  value={draft.product}
                  options={productOptions}
                  loading={catalogLoading}
                  placeholder={t("ps.dialog.pickProduct")}
                  onChange={(value) => setDraft({ ...draft, product: value })}
                />
              </div>
              <label className="space-y-1 text-xs font-medium text-ink-2">
                {t("ps.dialog.vat")}
                <select
                  className={field}
                  value={draft.vatPercent ?? ""}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      vatPercent: e.target.value === "" ? null : (e.target.value as "0" | "20"),
                    })
                  }
                >
                  <option value="">{t("ps.dialog.vatToComplete")}</option>
                  <option value="0">{f.percent(0, 0)}</option>
                  <option value="20">{f.percent(0.2, 0)}</option>
                </select>
              </label>
              {draft.projectCode.trim() !== "" && !knownProject && (
                <div className="space-y-1 sm:col-span-2">
                  <label htmlFor="mrr-ps-project-name" className="text-xs font-medium text-ink-2">
                    {t("ps.dialog.fields.projectName")}
                  </label>
                  <Input
                    id="mrr-ps-project-name"
                    value={draft.projectName}
                    onChange={(e) => setDraft({ ...draft, projectName: e.target.value })}
                  />
                </div>
              )}
            </div>

            <section
              className="space-y-3 rounded-lg border border-border/60 p-3"
              aria-labelledby="mrr-ps-fill"
            >
              <h3 id="mrr-ps-fill" className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                <Sparkles className="size-4 text-brand-text" aria-hidden strokeWidth={1.8} />{" "}
                {t("ps.fill.title")}
              </h3>
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1.4fr_0.8fr_auto]">
                <div className="space-y-1">
                  <label htmlFor="mrr-ps-fill-amount" className="text-xs font-medium text-ink-2">
                    {t("ps.fill.amount")}
                  </label>
                  <Input
                    id="mrr-ps-fill-amount"
                    inputMode="decimal"
                    className="figure text-right"
                    value={draft.fill.amount}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        fill: { ...draft.fill, amount: e.target.value.replace(",", ".") },
                      })
                    }
                  />
                </div>
                <label className="space-y-1 text-xs font-medium text-ink-2">
                  {t("ps.fill.from")}
                  <select
                    className={field}
                    value={draft.fill.from}
                    onChange={(e) => setDraft({ ...draft, fill: { ...draft.fill, from: e.target.value } })}
                  >
                    {forecast.map((m) => (
                      <option key={m} value={m}>
                        {f.month(m, true)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="space-y-1">
                  <label htmlFor="mrr-ps-fill-count" className="text-xs font-medium text-ink-2">
                    {t("ps.fill.count")}
                  </label>
                  <Input
                    id="mrr-ps-fill-count"
                    type="number"
                    min={1}
                    max={forecast.length}
                    className="figure text-right"
                    value={draft.fill.count}
                    onChange={(e) => setDraft({ ...draft, fill: { ...draft.fill, count: e.target.value } })}
                  />
                </div>
                <Button type="button" variant="outline" onClick={applyFill}>
                  {t("ps.fill.apply")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t("ps.fill.hint")}</p>
            </section>

            <section aria-labelledby="mrr-ps-months" className="space-y-2">
              <h3 id="mrr-ps-months" className="text-sm font-semibold text-ink">
                {t("ps.dialog.monthlyTitle")}
              </h3>
              {[...new Set(forecast.map((m) => m.slice(0, 4)))].map((y) => (
                <div key={y}>
                  <div className="eyebrow mb-1">{y}</div>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                    {forecast
                      .filter((m) => m.startsWith(`${y}-`))
                      .map((month) => {
                        const value = draft.cells[month] ?? "";
                        const invalid = value.trim() !== "" && !AMOUNT.test(value.trim());
                        return (
                          <label
                            key={month}
                            htmlFor={`mrr-ps-month-${month}`}
                            className="space-y-0.5 text-[11px] font-medium text-ink-2"
                          >
                            {shortMonth(month)}
                            <Input
                              id={`mrr-ps-month-${month}`}
                              inputMode="decimal"
                              className={cn("figure h-8 text-right", invalid && "border-destructive")}
                              aria-invalid={invalid}
                              value={value}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  cells: { ...draft.cells, [month]: e.target.value.replace(",", ".") },
                                })
                              }
                            />
                          </label>
                        );
                      })}
                  </div>
                </div>
              ))}
            </section>

            {scenarios.length > 1 && (
              <div className="rounded-lg border border-border/60 bg-card/40 p-3">
                <ScenarioScope
                  scenarios={scenarios}
                  currentId={scenario.id}
                  value={scope}
                  onChange={setScope}
                  disabled={busy}
                />
              </div>
            )}

            <DialogFooter>
              <Button variant="outline" onClick={() => setDraft(null)} disabled={busy}>
                {t("shared.cancel")}
              </Button>
              <Button
                disabled={
                  busy ||
                  targets.length === 0 ||
                  !draft.client.trim() ||
                  !draft.projectCode.trim() ||
                  !draft.product.trim() ||
                  !draftAmountsValid ||
                  (!draftHasAmount && draft.mode !== "edit") ||
                  !draftChanged
                }
                onClick={saveDraft}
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
              {removing &&
                t("ps.remove.text", {
                  client: removing.identity.client,
                  project: removing.identity.projectCode,
                  product: removing.identity.product,
                  scenarios: scenarios
                    .filter((s) => targets.includes(s.id))
                    .map((s) => s.code)
                    .join(", "),
                })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("shared.keep")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={async () => {
                const group = removing;
                setRemoving(null);
                if (group) {
                  await onSave(
                    {
                      mode: "delete",
                      original: identityKeyOf(group.identity),
                      identity: group.identity,
                      cells: [],
                    },
                    targets,
                  );
                }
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
