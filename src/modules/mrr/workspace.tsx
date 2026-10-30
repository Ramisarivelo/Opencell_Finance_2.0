"use client";

import {
  ArrowLeft,
  CalendarClock,
  CalendarPlus,
  Copy,
  Download,
  GitBranchPlus,
  LockKeyhole,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/shell/page-header";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFormat } from "@/i18n/use-format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { checkVersion } from "./engine/controls";
import type { EditRequest } from "./engine/edit";
import { addableYears } from "./engine/horizon";
import { listNegatives, unconfirmedCount } from "./engine/negatives";
import type { PsCatalog } from "./engine/ps-catalog";
import type { PsGridRequest } from "./engine/ps-grid";
import { computeScenario, defaultFiscalYear, fiscalYears, yearKpis } from "./engine/scenario";
import {
  addMrrYear,
  archiveMrrVersion,
  type CatalogItem,
  type CreateInput,
  changeMrrClosing,
  confirmNegativeMrr,
  createMrrVersion,
  deleteMrrDraft,
  editMrr,
  editMrrScenarios,
  type MrrState,
  manageMrr,
  mrrCatalog,
  mrrPsCatalog,
  mrrState,
  newMrrVersionFrom,
  previewClosingChange,
  refreshMrrActuals,
  removeMrrLastYear,
  renameMrrVersion,
  savePsGrid,
  undoMrrEdit,
  validateMrr,
} from "./server/actions";
import type { VersionListItem } from "./server/repository";
import { AddYearDialog } from "./ui/add-year-dialog";
import { ClientsView } from "./ui/clients-view";
import { ClosingDialog } from "./ui/closing-dialog";
import { CreateDialog } from "./ui/create-dialog";
import { Dashboard } from "./ui/dashboard";
import { HistoryView } from "./ui/history-view";
import { LinesView } from "./ui/lines-view";
import { MovementSheet, type SheetTarget } from "./ui/movement-sheet";
import { PsView } from "./ui/ps-view";
import { VersionsView } from "./ui/versions-view";
import { exportFileName, exportMrr, exportWarnings } from "./workbook";

const field = "h-9 rounded-md border border-input bg-background px-3 text-sm";
const empty: MrrState = {
  canEdit: false,
  versions: [],
  data: null,
  changes: [],
  negativeAcks: [],
  facts: { available: false, fetchedAt: null, rowCount: 0 },
  forecast: {
    available: false,
    fetchedAt: null,
    rowCount: 0,
    hasMrrColumn: false,
    discovery: [],
    warnings: [],
  },
};

type Confirm = "validate" | "delete" | null;
type ScenarioDialog = { mode: "create" | "rename" | "delete" } | null;

export function MrrWorkspace({ initialVersionId }: { initialVersionId?: string | null }) {
  const t = useTranslations("mrr");
  const f = useFormat();
  const lang = useLocale() === "en" ? "en" : "fr";
  const [state, setState] = useState<MrrState>(empty);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scenarioId, setScenarioId] = useState("");
  const [year, setYear] = useState<number | null>(null);
  const [tab, setTab] = useState("dashboard");
  const [create, setCreate] = useState<{ mode: CreateInput["mode"]; source: string | null } | null>(null);
  const [sheet, setSheet] = useState<{ open: boolean; target: SheetTarget }>({
    open: false,
    target: { type: "all", month: null },
  });
  const [closingOpen, setClosingOpen] = useState(false);
  const [yearOpen, setYearOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [scenarioDialog, setScenarioDialog] = useState<ScenarioDialog>(null);
  const [scenarioCode, setScenarioCode] = useState("");
  const [scenarioLabel, setScenarioLabel] = useState("");
  const [renameLabel, setRenameLabel] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogItem[] | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [psCatalog, setPsCatalog] = useState<PsCatalog | null>(null);
  const [psCatalogLoading, setPsCatalogLoading] = useState(false);

  function syncUrl(id: string | null) {
    try {
      const url = new URL(window.location.href);
      if (id) url.searchParams.set("v", id);
      else url.searchParams.delete("v");
      window.history.replaceState(null, "", url);
    } catch {
      // L'adresse reste telle quelle : sans conséquence sur l'écran.
    }
  }

  function adopt(next: MrrState) {
    setState(next);
    syncUrl(next.data?.version.id ?? null);
    if (next.data && !next.data.scenarios.some((s) => s.id === scenarioId)) {
      setScenarioId(next.data.scenarios[0]?.id ?? "");
    }
  }

  async function run(work: () => Promise<MrrState>, success?: string): Promise<boolean> {
    setBusy(true);
    setError("");
    try {
      const next = await work();
      adopt(next);
      if (success) toast.success(success);
      for (const notice of (next as { notices?: string[] }).notices ?? [])
        /^(ATTENTION|WARNING)\b/.test(notice)
          ? toast.error(notice, { duration: 30000 })
          : toast.warning(notice, { duration: 15000 });
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : t("workspace.operationFailed");
      setError(message);
      toast.error(message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: chargement initial uniquement.
  useEffect(() => {
    let active = true;
    mrrState(initialVersionId ?? null)
      .then((next) => {
        if (!active) return;
        setState(next);
        setScenarioId(next.data?.scenarios[0]?.id ?? "");
        setLoaded(true);
      })
      .catch((e) => {
        if (!active) return;
        setError(String(e instanceof Error ? e.message : e));
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const data = state.data;
  const scenario = data?.scenarios.find((s) => s.id === scenarioId) ?? data?.scenarios[0];
  const lines = useMemo(
    () => data?.lines.filter((l) => l.scenarioId === scenario?.id) ?? [],
    [data, scenario?.id],
  );
  const ps = useMemo(() => data?.ps.filter((p) => p.scenarioId === scenario?.id) ?? [], [data, scenario?.id]);
  const computed = useMemo(
    () => (data && scenario ? computeScenario(lines, data.horizon, data.closingMonth, scenario.code) : null),
    [data, scenario, lines],
  );
  const years = data ? fiscalYears(data.horizon) : [];
  const selectedYear =
    year !== null && years.includes(year)
      ? year
      : data
        ? defaultFiscalYear(data.horizon, data.closingMonth)
        : 0;
  const kpis = useMemo(
    () => (computed && data ? yearKpis(computed, ps, selectedYear) : null),
    [computed, data, ps, selectedYear],
  );
  const controls = useMemo(
    () => (data ? checkVersion(data, lang, state.negativeAcks) : null),
    [data, lang, state.negativeAcks],
  );
  const negatives = useMemo(
    () => (data ? listNegatives(data, state.negativeAcks) : []),
    [data, state.negativeAcks],
  );
  const unconfirmedNegatives = unconfirmedCount(negatives);
  const status = data?.version.status;
  const canEdit = state.canEdit;
  const isDraft = status === "DRAFT" && canEdit;
  const readOnly = !canEdit
    ? "viewer"
    : status === "VALIDATED"
      ? "validated"
      : status === "ARCHIVED"
        ? "archived"
        : null;
  const blockingText = controls?.blocking.map((c) => `${c.label} (${c.count})`).join(", ") ?? "";

  function openSheet(target: SheetTarget) {
    setSheet({ open: true, target });
    if (!catalog && !catalogLoading && state.facts.available) {
      setCatalogLoading(true);
      mrrCatalog()
        .then(setCatalog)
        .catch(() => setCatalog([]))
        .finally(() => setCatalogLoading(false));
    }
  }

  // Catalogues clients / projets / sous-catégories de la saisie des Professional Services.
  // biome-ignore lint/correctness/useExhaustiveDependencies: chargé une fois, à la première ouverture de l'onglet.
  useEffect(() => {
    if (tab !== "ps" || psCatalog || psCatalogLoading || !state.facts.available) return;
    setPsCatalogLoading(true);
    mrrPsCatalog()
      .then(setPsCatalog)
      .catch(() => setPsCatalog({ clients: [], projects: [], products: [] }))
      .finally(() => setPsCatalogLoading(false));
  }, [tab, state.facts.available]);

  /** Message de portée : scénarios modifiés et scénarios ignorés (avec la raison). */
  function reportScope(applied: string[], skipped: { scenario: string; reason: string }[]) {
    for (const item of skipped) {
      toast.warning(t("scope.skipped", { scenario: item.scenario, reason: item.reason }), {
        duration: 15000,
      });
    }
    return applied.length > 1
      ? t("scope.applied", { count: applied.length, list: applied.join(", ") })
      : undefined;
  }

  async function saveEdit(request: EditRequest, targetIds?: string[]): Promise<boolean> {
    if (!data || !scenario) return false;
    const scoped = targetIds !== undefined && !(targetIds.length === 1 && targetIds[0] === scenario.id);
    setBusy(true);
    try {
      const result = scoped
        ? await editMrrScenarios(data.version.id, data.version.revision, scenario.id, targetIds, request)
        : await editMrr(data.version.id, data.version.revision, scenario.id, request);
      adopt(result.state);
      const undo = result.undo;
      const scopeNote = "applied" in result ? reportScope(result.applied, result.skipped) : undefined;
      toast.success(result.summary, {
        description: scopeNote,
        duration: 12000,
        position: "bottom-left",
        action: undo
          ? {
              label: t("workspace.undo"),
              onClick: async () => {
                setBusy(true);
                try {
                  adopt(
                    await undoMrrEdit(
                      data.version.id,
                      undo.revision,
                      undo.patch,
                      result.summary,
                      result.meta ?? undefined,
                    ),
                  );
                  toast.message(t("workspace.undone"));
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : t("workspace.undoFailed"));
                } finally {
                  setBusy(false);
                }
              },
            }
          : undefined,
      });
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("workspace.editFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function savePs(request: PsGridRequest, targetIds: string[]): Promise<boolean> {
    if (!data) return false;
    setBusy(true);
    setError("");
    try {
      const result = await savePsGrid(data.version.id, data.version.revision, targetIds, request);
      adopt(result.state);
      toast.success(request.mode === "delete" ? t("workspace.psDeleted") : t("workspace.psSaved"), {
        description: reportScope(result.applied, result.skipped),
      });
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : t("workspace.operationFailed");
      setError(message);
      toast.error(message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function exportBook() {
    if (!data) return;
    try {
      await downloadWorkbook(await exportMrr(data), exportFileName(data));
      const warnings = exportWarnings(data, lang);
      toast.success(t("workspace.exported"));
      for (const w of warnings.slice(0, 3)) toast.warning(w, { duration: 10000 });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("workspace.exportFailed"));
    }
  }

  const onCreateFromVersion = (v: VersionListItem) =>
    run(
      () => newMrrVersionFrom(v.id),
      t("workspace.draftCreatedFrom", { number: v.number + 1, source: v.number }),
    );

  async function saveScenario() {
    if (!data || !scenario) return;
    const ok = await run(() =>
      manageMrr(data.version.id, data.version.revision, {
        action:
          scenarioDialog?.mode === "rename"
            ? "scenario-rename"
            : scenarioDialog?.mode === "delete"
              ? "scenario-delete"
              : "scenario-create",
        id: scenario.id,
        code: scenarioCode,
        label: scenarioLabel,
        copyFrom: scenario.id,
      }),
    );
    if (ok) setScenarioDialog(null);
  }

  const inVersion = data !== null && scenario !== undefined && computed !== null && kpis !== null;
  const primary = !canEdit ? undefined : !inVersion ? (
    <Button disabled={busy} onClick={() => setCreate({ mode: "empty", source: null })}>
      {t("workspace.newMrr")}
    </Button>
  ) : isDraft ? (
    <Button
      disabled={busy || !controls?.valid}
      title={controls?.valid ? undefined : t("workspace.validationBlocked", { reasons: blockingText })}
      onClick={() => setConfirm("validate")}
    >
      {t("workspace.validateVersion")}
    </Button>
  ) : status === "VALIDATED" ? (
    <Button
      disabled={busy}
      onClick={() =>
        data && onCreateFromVersion({ ...data.version, closingMonth: data.closingMonth } as VersionListItem)
      }
    >
      {t("workspace.createVersion", { number: (data?.version.number ?? 0) + 1 })}
    </Button>
  ) : undefined;

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("workspace.title")}
        description={inVersion ? t("workspace.descriptionVersion") : t("workspace.descriptionList")}
        actions={primary}
      />
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-danger-tint p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}

      {!loaded && (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}

      {loaded && !inVersion && (
        <VersionsView
          canEdit={canEdit}
          versions={state.versions}
          busy={busy}
          onOpen={(id) => run(() => mrrState(id))}
          onNewVersion={onCreateFromVersion}
          onDuplicate={(v) => setCreate({ mode: "duplicate", source: v.id })}
          onRename={async (v, label) =>
            run(() => renameMrrVersion(v.id, label, null), t("workspace.versionRenamed"))
          }
          onArchive={(v) =>
            run(() => archiveMrrVersion(v.id), t("workspace.versionArchived", { number: v.number }))
          }
          onDelete={(v) =>
            run(() => deleteMrrDraft(v.id, null), t("workspace.draftDeletedNumbered", { number: v.number }))
          }
          onCreate={() => setCreate({ mode: "empty", source: null })}
        />
      )}

      {loaded && inVersion && data && scenario && computed && kpis && (
        <>
          <div className="glass flex flex-wrap items-center gap-x-4 gap-y-3 p-3">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => mrrState(null))}>
              <ArrowLeft aria-hidden /> {t("workspace.versions")}
            </Button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-heading text-base font-semibold text-ink">
                  {t("shared.closingMonth", { month: f.month(data.closingMonth, true) })} ·{" "}
                  <span className="figure">v{data.version.number}</span>
                </span>
                {data.version.label && (
                  <span className="text-sm text-ink-2">
                    {t("shared.quoted", { text: data.version.label })}
                  </span>
                )}
                <Badge
                  variant={status === "VALIDATED" ? "success" : status === "DRAFT" ? "warning" : "secondary"}
                >
                  {t(`shared.status.${data.version.status}`)}
                </Badge>
                {unconfirmedNegatives > 0 && (
                  <button
                    type="button"
                    title={t("workspace.negativeBadgeHint")}
                    data-testid="negative-badge"
                    onClick={() => setTab("history")}
                  >
                    <Badge variant="warning" className="cursor-pointer">
                      {t("workspace.negativeBadge", { count: unconfirmedNegatives })}
                    </Badge>
                  </button>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <LockKeyhole className="size-3" aria-hidden strokeWidth={1.8} />
                {t("workspace.actualUntil", { month: f.month(data.closingMonth, true) })}
                {isDraft && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-brand-text underline-offset-2 hover:underline"
                    onClick={() => setClosingOpen(true)}
                    disabled={busy}
                  >
                    <CalendarClock className="size-3" aria-hidden /> {t("workspace.changeClosing")}
                  </button>
                )}
              </div>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <select
                aria-label={t("workspace.scenario")}
                className={field}
                value={scenario.id}
                onChange={(e) => setScenarioId(e.target.value)}
              >
                {data.scenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.label}
                  </option>
                ))}
              </select>
              <select
                aria-label={t("workspace.fiscalYear")}
                className={field}
                value={selectedYear}
                onChange={(e) => setYear(Number(e.target.value))}
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    {t("workspace.fiscalYearOption", { year: y })}
                  </option>
                ))}
              </select>
              {isDraft && addableYears(data.horizon).length > 0 && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setYearOpen(true)}>
                  <CalendarPlus aria-hidden />{" "}
                  {t("workspace.addYear", { year: addableYears(data.horizon)[0] })}
                </Button>
              )}
              {isDraft && data.version.actualsSource === "import" && (
                <Badge variant="warning" title={t("workspace.importedActualsHint")}>
                  {t("workspace.importedActuals")}
                </Badge>
              )}
              {isDraft && state.facts.available && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    run(
                      () => refreshMrrActuals(data.version.id, data.version.revision),
                      t("workspace.actualsAligned"),
                    )
                  }
                >
                  <RefreshCw aria-hidden /> {t("workspace.alignActuals")}
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={exportBook} disabled={busy}>
                <Download aria-hidden /> {t("workspace.export")}
              </Button>
              {canEdit && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button variant="outline" size="icon-sm" aria-label={t("workspace.moreActions")} />
                    }
                  >
                    <MoreHorizontal aria-hidden />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    <DropdownMenuItem
                      onClick={() =>
                        onCreateFromVersion({
                          ...data.version,
                          closingMonth: data.closingMonth,
                        } as VersionListItem)
                      }
                    >
                      <GitBranchPlus aria-hidden />{" "}
                      {t("shared.newVersionFrom", { number: data.version.number })}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setCreate({ mode: "duplicate", source: data.version.id })}
                    >
                      <Copy aria-hidden /> {t("shared.duplicate")}
                    </DropdownMenuItem>
                    {status !== "ARCHIVED" && (
                      <DropdownMenuItem onClick={() => setRenameLabel(data.version.label ?? "")}>
                        <Pencil aria-hidden /> {t("workspace.renameVersion")}
                      </DropdownMenuItem>
                    )}
                    {isDraft && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => {
                            setScenarioCode("");
                            setScenarioLabel("");
                            setScenarioDialog({ mode: "create" });
                          }}
                        >
                          {t("workspace.scenarioAddMenu")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => {
                            setScenarioCode(scenario.code);
                            setScenarioLabel(scenario.label);
                            setScenarioDialog({ mode: "rename" });
                          }}
                        >
                          {t("workspace.scenarioRename")}
                        </DropdownMenuItem>
                        {data.scenarios.length > 1 && (
                          <DropdownMenuItem
                            className="text-destructive"
                            onClick={() => {
                              setScenarioCode(scenario.code);
                              setScenarioLabel(scenario.label);
                              setScenarioDialog({ mode: "delete" });
                            }}
                          >
                            {t("workspace.scenarioDelete")}
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem className="text-destructive" onClick={() => setConfirm("delete")}>
                          <Trash2 aria-hidden /> {t("workspace.deleteThisDraft")}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>

          {status === "VALIDATED" && (
            <p className="flex items-center gap-2 rounded-lg bg-info-tint px-3 py-2 text-sm text-info">
              <LockKeyhole className="size-4 shrink-0" aria-hidden strokeWidth={1.8} />
              {t("workspace.validatedNotice", { number: data.version.number + 1 })}
            </p>
          )}

          <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
            <TabsList variant="line" className="h-9 border-b">
              {["dashboard", "lines", "clients", "ps", "history"].map((key) => (
                <TabsTrigger key={key} value={key} className="flex-none px-3">
                  {t(`workspace.tabs.${key}`)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          {tab === "dashboard" && (
            <Dashboard
              data={data}
              computed={computed}
              kpis={kpis}
              year={selectedYear}
              years={years}
              onYearChange={setYear}
              onOpenSheet={openSheet}
              onGoTab={setTab}
            />
          )}
          {tab === "lines" && (
            <LinesView
              data={data}
              scenario={scenario}
              lines={lines}
              computed={computed}
              year={selectedYear}
              editable={isDraft}
              busy={busy}
              onAdd={() => openSheet({ type: "New", month: null })}
              onSave={saveEdit}
            />
          )}
          {tab === "clients" && <ClientsView lines={lines} computed={computed} year={selectedYear} />}
          {tab === "ps" && (
            <PsView
              data={data}
              scenarios={data.scenarios}
              scenario={scenario}
              rows={ps}
              year={selectedYear}
              editable={isDraft}
              busy={busy}
              catalog={psCatalog}
              catalogLoading={psCatalogLoading}
              onSave={(request: PsGridRequest, targetIds: string[]) => savePs(request, targetIds)}
            />
          )}
          {tab === "history" && (
            <HistoryView
              controls={controls}
              changes={state.changes}
              negatives={negatives}
              editable={isDraft}
              busy={busy}
              onConfirmNegatives={async (cells, confirmValue, note) => {
                await run(
                  () => confirmNegativeMrr(data.version.id, cells, confirmValue, note),
                  t(confirmValue ? "history.negatives.done" : "history.negatives.undone", {
                    count: cells.length,
                  }),
                );
              }}
            />
          )}

          <MovementSheet
            open={sheet.open}
            onOpenChange={(open) => setSheet((s) => ({ ...s, open }))}
            target={sheet.target}
            onTargetChange={(target) => setSheet((s) => ({ ...s, target }))}
            data={data}
            scenario={scenario}
            lines={lines}
            computed={computed}
            year={selectedYear}
            catalog={catalog}
            catalogLoading={catalogLoading}
            readOnly={readOnly}
            onCreateVersion={async () => {
              setSheet((s) => ({ ...s, open: false }));
              await onCreateFromVersion({
                ...data.version,
                closingMonth: data.closingMonth,
              } as VersionListItem);
            }}
            onSave={saveEdit}
            busy={busy}
          />
          {isDraft && (
            <AddYearDialog
              open={yearOpen}
              onOpenChange={setYearOpen}
              data={data}
              busy={busy}
              onAdd={async (target) => {
                const ok = await run(
                  () => addMrrYear(data.version.id, data.version.revision, target),
                  t("workspace.yearAdded", { target, lastYear: data.horizon.end.slice(0, 4) }),
                );
                if (ok) setYear(target);
                return ok;
              }}
              onRemove={async () => {
                const ok = await run(
                  () => removeMrrLastYear(data.version.id, data.version.revision),
                  t("workspace.yearRemoved"),
                );
                if (ok) setYear(null);
                return ok;
              }}
            />
          )}
          {isDraft && (
            <ClosingDialog
              open={closingOpen}
              onOpenChange={setClosingOpen}
              data={data}
              busy={busy}
              onPreview={(closing) => previewClosingChange(data.version.id, closing)}
              onConfirm={(closing) =>
                run(
                  () => changeMrrClosing(data.version.id, data.version.revision, closing),
                  t("workspace.closingMoved", { month: f.month(closing, true) }),
                )
              }
            />
          )}
        </>
      )}

      <CreateDialog
        open={create !== null}
        onOpenChange={(open) => !open && setCreate(null)}
        versions={state.versions}
        factsAvailable={state.facts.available}
        forecast={state.forecast}
        onRefreshForecast={async () => {
          const response = await fetch("/api/mrr/forecast", { method: "POST" });
          const body = (await response.json()) as { error?: string };
          if (!response.ok) throw new Error(body.error ?? t("workspace.forecastExtractFailed"));
          setState(await mrrState(data?.version.id ?? null));
          toast.success(t("workspace.forecastRefreshed"));
        }}
        initialMode={create?.mode ?? "empty"}
        initialSource={create?.source ?? null}
        busy={busy}
        onCreate={(input) => run(() => createMrrVersion(input), t("workspace.draftCreated"))}
        onOpenVersion={(id) => run(() => mrrState(id))}
        onDeleteDraft={async (id) => {
          const ok = await run(
            () => deleteMrrDraft(id, data?.version.id ?? null),
            t("workspace.draftDeletedMonthFree"),
          );
          return ok;
        }}
      />

      <AlertDialog open={confirm === "validate"} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("workspace.validate.title", { number: data?.version.number ?? 0 })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("workspace.validate.text", { month: data ? f.month(data.closingMonth, true) : "" })}
              {unconfirmedNegatives > 0 && (
                <span className="mt-2 block text-warning" data-testid="validate-negative-notice">
                  {t("workspace.validate.negativeNotice", { count: unconfirmedNegatives })}
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("workspace.validate.notNow")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirm(null);
                if (data)
                  run(
                    () => validateMrr(data.version.id, data.version.revision),
                    t("workspace.validate.done", { number: data.version.number }),
                  );
              }}
            >
              {t("workspace.validateVersion")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === "delete"} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("shared.deleteDraftTitle", { number: data?.version.number ?? 0 })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t("workspace.deleteDraftText")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("shared.keep")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => {
                setConfirm(null);
                if (data) run(() => deleteMrrDraft(data.version.id, null), t("workspace.draftDeleted"));
              }}
            >
              {t("shared.deleteDraft")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={renameLabel !== null} onOpenChange={(open) => !open && setRenameLabel(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("shared.renameVersionTitle", { number: data?.version.number ?? 0 })}</DialogTitle>
            <DialogDescription>{t("shared.renameVersionHint")}</DialogDescription>
          </DialogHeader>
          <Input
            value={renameLabel ?? ""}
            maxLength={120}
            onChange={(e) => setRenameLabel(e.target.value)}
            placeholder={t("shared.renamePlaceholder")}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameLabel(null)}>
              {t("shared.cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                if (
                  data &&
                  (await run(
                    () => renameMrrVersion(data.version.id, renameLabel ?? "", data.version.id),
                    t("workspace.versionRenamed"),
                  ))
                )
                  setRenameLabel(null);
              }}
            >
              {t("shared.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={scenarioDialog !== null} onOpenChange={(open) => !open && setScenarioDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {scenarioDialog?.mode === "create"
                ? t("workspace.scenarioDialog.addTitle")
                : scenarioDialog?.mode === "rename"
                  ? t("workspace.scenarioRename")
                  : t("workspace.scenarioDelete")}
            </DialogTitle>
            <DialogDescription>
              {scenarioDialog?.mode === "create"
                ? t("workspace.scenarioDialog.addText")
                : scenarioDialog?.mode === "delete"
                  ? t("workspace.scenarioDialog.deleteText", { code: scenario?.code ?? "" })
                  : t("workspace.scenarioDialog.renameText")}
            </DialogDescription>
          </DialogHeader>
          {scenarioDialog?.mode !== "delete" && (
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <label htmlFor="mrr-scenario-code" className="text-xs font-medium text-ink-2">
                  {t("workspace.scenarioDialog.code")}
                </label>
                <Input
                  id="mrr-scenario-code"
                  value={scenarioCode}
                  onChange={(e) => setScenarioCode(e.target.value)}
                  placeholder="BC"
                />
              </div>
              <div className="col-span-2 space-y-1">
                <label htmlFor="mrr-scenario-label" className="text-xs font-medium text-ink-2">
                  {t("workspace.scenarioDialog.name")}
                </label>
                <Input
                  id="mrr-scenario-label"
                  value={scenarioLabel}
                  onChange={(e) => setScenarioLabel(e.target.value)}
                  placeholder="Board - Forecast"
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setScenarioDialog(null)}>
              {t("shared.cancel")}
            </Button>
            <Button
              variant={scenarioDialog?.mode === "delete" ? "destructive" : "default"}
              disabled={
                busy || (scenarioDialog?.mode !== "delete" && (!scenarioCode.trim() || !scenarioLabel.trim()))
              }
              onClick={saveScenario}
            >
              {scenarioDialog?.mode === "delete" ? t("shared.delete") : t("shared.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
