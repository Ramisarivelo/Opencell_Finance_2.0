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
import { frMonth } from "@/lib/core/format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { checkVersion } from "./engine/controls";
import type { EditRequest } from "./engine/edit";
import { addableYears } from "./engine/horizon";
import { VERSION_STATUS_LABELS } from "./engine/model";
import { computeScenario, defaultFiscalYear, fiscalYears, yearKpis } from "./engine/scenario";
import {
  addMrrYear,
  archiveMrrVersion,
  type CatalogItem,
  type CreateInput,
  changeMrrClosing,
  createMrrVersion,
  deleteMrrDraft,
  editMrr,
  type MrrState,
  manageMrr,
  mrrCatalog,
  mrrState,
  newMrrVersionFrom,
  previewClosingChange,
  refreshMrrActuals,
  removeMrrLastYear,
  renameMrrVersion,
  undoMrrEdit,
  validateMrr,
} from "./server/actions";
import type { VersionListItem } from "./server/repository";
import { AddYearDialog } from "./ui/add-year-dialog";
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
  versions: [],
  data: null,
  changes: [],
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
        notice.startsWith("ATTENTION")
          ? toast.error(notice, { duration: 30000 })
          : toast.warning(notice, { duration: 15000 });
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : "Opération impossible.";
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
  const controls = useMemo(() => (data ? checkVersion(data) : null), [data]);
  const status = data?.version.status;
  const isDraft = status === "DRAFT";
  const readOnly = status === "VALIDATED" ? "validated" : status === "ARCHIVED" ? "archived" : null;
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

  async function saveEdit(request: EditRequest): Promise<boolean> {
    if (!data || !scenario) return false;
    setBusy(true);
    try {
      const result = await editMrr(data.version.id, data.version.revision, scenario.id, request);
      adopt(result.state);
      const undo = result.undo;
      toast.success(result.summary, {
        duration: 12000,
        position: "bottom-left",
        action: undo
          ? {
              label: "Annuler",
              onClick: async () => {
                setBusy(true);
                try {
                  adopt(
                    await undoMrrEdit(
                      data.version.id,
                      undo.revision,
                      undo.patch,
                      result.summary,
                      result.meta,
                    ),
                  );
                  toast.message("Modification annulée.");
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "Annulation impossible.");
                } finally {
                  setBusy(false);
                }
              },
            }
          : undefined,
      });
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Modification impossible.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function exportBook() {
    if (!data) return;
    try {
      await downloadWorkbook(await exportMrr(data), exportFileName(data));
      const warnings = exportWarnings(data);
      toast.success("Classeur exporté au format de la Base de facturation.");
      for (const w of warnings.slice(0, 3)) toast.warning(w, { duration: 10000 });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export impossible.");
    }
  }

  const onCreateFromVersion = (v: VersionListItem) =>
    run(() => newMrrVersionFrom(v.id), `Brouillon v${v.number + 1} créé à partir de v${v.number}.`);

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
  const primary = !inVersion ? (
    <Button disabled={busy} onClick={() => setCreate({ mode: "empty", source: null })}>
      Nouveau MRR
    </Button>
  ) : isDraft ? (
    <Button
      disabled={busy || !controls?.valid}
      title={controls?.valid ? undefined : `Validation impossible : ${blockingText}`}
      onClick={() => setConfirm("validate")}
    >
      Valider la version
    </Button>
  ) : status === "VALIDATED" ? (
    <Button
      disabled={busy}
      onClick={() =>
        data && onCreateFromVersion({ ...data.version, closingMonth: data.closingMonth } as VersionListItem)
      }
    >
      Créer la version v{(data?.version.number ?? 0) + 1}
    </Button>
  ) : undefined;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Créer / gérer mon MRR"
        description={
          inVersion
            ? "Pilotez vos prévisions : du mouvement mensuel au revenu annuel."
            : "Vos versions du MRR : reprenez un brouillon, faites évoluer une version validée ou démarrez un nouveau mois de clôture."
        }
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
          versions={state.versions}
          busy={busy}
          onOpen={(id) => run(() => mrrState(id))}
          onNewVersion={onCreateFromVersion}
          onDuplicate={(v) => setCreate({ mode: "duplicate", source: v.id })}
          onRename={async (v, label) => run(() => renameMrrVersion(v.id, label, null), "Version renommée.")}
          onArchive={(v) => run(() => archiveMrrVersion(v.id), `Version v${v.number} archivée.`)}
          onDelete={(v) => run(() => deleteMrrDraft(v.id, null), `Brouillon v${v.number} supprimé.`)}
          onCreate={() => setCreate({ mode: "empty", source: null })}
        />
      )}

      {loaded && inVersion && data && scenario && computed && kpis && (
        <>
          <div className="glass flex flex-wrap items-center gap-x-4 gap-y-3 p-3">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(() => mrrState(null))}>
              <ArrowLeft aria-hidden /> Versions
            </Button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-heading text-base font-semibold text-ink">
                  Clôture {frMonth(data.closingMonth, true)} ·{" "}
                  <span className="figure">v{data.version.number}</span>
                </span>
                {data.version.label && <span className="text-sm text-ink-2">« {data.version.label} »</span>}
                <Badge
                  variant={status === "VALIDATED" ? "success" : status === "DRAFT" ? "warning" : "secondary"}
                >
                  {VERSION_STATUS_LABELS[data.version.status]}
                </Badge>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <LockKeyhole className="size-3" aria-hidden strokeWidth={1.8} />
                Réel jusqu'à {frMonth(data.closingMonth, true)}, prévision ensuite
                {isDraft && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-brand-text underline-offset-2 hover:underline"
                    onClick={() => setClosingOpen(true)}
                    disabled={busy}
                  >
                    <CalendarClock className="size-3" aria-hidden /> Changer la clôture
                  </button>
                )}
              </div>
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <select
                aria-label="Scénario"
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
                aria-label="Exercice"
                className={field}
                value={selectedYear}
                onChange={(e) => setYear(Number(e.target.value))}
              >
                {years.map((y) => (
                  <option key={y} value={y}>
                    Exercice {y}
                  </option>
                ))}
              </select>
              {isDraft && addableYears(data.horizon).length > 0 && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setYearOpen(true)}>
                  <CalendarPlus aria-hidden /> Ajouter l'année {addableYears(data.horizon)[0]}
                </Button>
              )}
              {isDraft && data.version.actualsSource === "import" && (
                <Badge
                  variant="warning"
                  title="Les mois réels viennent du classeur importé, pas de Fact_Revenue."
                >
                  Réels du classeur : non alignés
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
                      "Mois réels alignés sur Fact_Revenue.",
                    )
                  }
                >
                  <RefreshCw aria-hidden /> Aligner sur Fact_Revenue
                </Button>
              )}
              <Button variant="outline" size="sm" onClick={exportBook} disabled={busy}>
                <Download aria-hidden /> Exporter
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={<Button variant="outline" size="icon-sm" aria-label="Plus d'actions" />}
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
                    <GitBranchPlus aria-hidden /> Nouvelle version à partir de v{data.version.number}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setCreate({ mode: "duplicate", source: data.version.id })}>
                    <Copy aria-hidden /> Dupliquer…
                  </DropdownMenuItem>
                  {status !== "ARCHIVED" && (
                    <DropdownMenuItem onClick={() => setRenameLabel(data.version.label ?? "")}>
                      <Pencil aria-hidden /> Renommer la version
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
                        Ajouter un scénario (copie du courant)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          setScenarioCode(scenario.code);
                          setScenarioLabel(scenario.label);
                          setScenarioDialog({ mode: "rename" });
                        }}
                      >
                        Renommer le scénario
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
                          Supprimer le scénario
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-destructive" onClick={() => setConfirm("delete")}>
                        <Trash2 aria-hidden /> Supprimer ce brouillon
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {status === "VALIDATED" && (
            <p className="flex items-center gap-2 rounded-lg bg-info-tint px-3 py-2 text-sm text-info">
              <LockKeyhole className="size-4 shrink-0" aria-hidden strokeWidth={1.8} />
              Version validée : elle est figée. Créez la version v{data.version.number + 1} pour la faire
              évoluer.
            </p>
          )}

          <Tabs value={tab} onValueChange={(v) => setTab(String(v))}>
            <TabsList variant="line" className="h-9 border-b">
              {[
                ["dashboard", "Tableau de bord"],
                ["lines", "Lignes MRR"],
                ["ps", "Professional Services"],
                ["history", "Historique et contrôles"],
              ].map(([key, title]) => (
                <TabsTrigger key={key} value={key} className="flex-none px-3">
                  {title}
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
          {tab === "ps" && (
            <PsView
              data={data}
              rows={ps}
              editable={isDraft}
              busy={busy}
              onSave={async (input) =>
                run(
                  () =>
                    manageMrr(data.version.id, data.version.revision, {
                      action: "ps-save",
                      id: input.id,
                      scenarioId: scenario.id,
                      client: input.client,
                      projectCode: input.projectCode,
                      projectName: input.projectName,
                      product: input.product,
                      month: input.month,
                      amount: input.amount,
                      vatPercent: input.vatPercent,
                    }),
                  "Prestation enregistrée.",
                )
              }
              onDelete={(row) =>
                run(
                  () =>
                    manageMrr(data.version.id, data.version.revision, { action: "ps-delete", id: row.id }),
                  "Prestation supprimée.",
                )
              }
            />
          )}
          {tab === "history" && <HistoryView controls={controls} changes={state.changes} />}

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
                  `Budget ${target} ajouté : report de décembre ${data.horizon.end.slice(0, 4)} sur tous les mois.`,
                );
                if (ok) setYear(target);
                return ok;
              }}
              onRemove={async () => {
                const ok = await run(
                  () => removeMrrLastYear(data.version.id, data.version.revision),
                  "Dernière année retirée.",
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
                  `Clôture déplacée sur ${frMonth(closing, true)}.`,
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
          if (!response.ok) throw new Error(body.error ?? "Extraction des prévisions impossible.");
          setState(await mrrState(data?.version.id ?? null));
          toast.success("Prévisions Power BI actualisées.");
        }}
        initialMode={create?.mode ?? "empty"}
        initialSource={create?.source ?? null}
        busy={busy}
        onCreate={(input) => run(() => createMrrVersion(input), "Brouillon créé.")}
        onOpenVersion={(id) => run(() => mrrState(id))}
        onDeleteDraft={async (id) => {
          const ok = await run(
            () => deleteMrrDraft(id, data?.version.id ?? null),
            "Brouillon supprimé : le mois est libre.",
          );
          return ok;
        }}
      />

      <AlertDialog open={confirm === "validate"} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Valider la version v{data?.version.number} ?</AlertDialogTitle>
            <AlertDialogDescription>
              Elle devient la référence de la clôture {data ? frMonth(data.closingMonth, true) : ""} et peut
              alimenter la Base de facturation. Une version validée est figée : pour la faire évoluer, vous
              créerez la version suivante.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Pas maintenant</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirm(null);
                if (data)
                  run(
                    () => validateMrr(data.version.id, data.version.revision),
                    `Version v${data.version.number} validée.`,
                  );
              }}
            >
              Valider la version
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === "delete"} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer le brouillon v{data?.version.number} ?</AlertDialogTitle>
            <AlertDialogDescription>
              Le brouillon et ses modifications seront supprimés définitivement. Le mois de clôture redevient
              libre pour un nouveau MRR.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Conserver</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() => {
                setConfirm(null);
                if (data) run(() => deleteMrrDraft(data.version.id, null), "Brouillon supprimé.");
              }}
            >
              Supprimer le brouillon
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={renameLabel !== null} onOpenChange={(open) => !open && setRenameLabel(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Renommer la version v{data?.version.number}</DialogTitle>
            <DialogDescription>Un nom libre aide à distinguer les versions d'un même mois.</DialogDescription>
          </DialogHeader>
          <Input
            value={renameLabel ?? ""}
            maxLength={120}
            onChange={(e) => setRenameLabel(e.target.value)}
            placeholder="Hypothèses prudentes…"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameLabel(null)}>
              Annuler
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                if (
                  data &&
                  (await run(
                    () => renameMrrVersion(data.version.id, renameLabel ?? "", data.version.id),
                    "Version renommée.",
                  ))
                )
                  setRenameLabel(null);
              }}
            >
              Enregistrer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={scenarioDialog !== null} onOpenChange={(open) => !open && setScenarioDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {scenarioDialog?.mode === "create"
                ? "Ajouter un scénario"
                : scenarioDialog?.mode === "rename"
                  ? "Renommer le scénario"
                  : "Supprimer le scénario"}
            </DialogTitle>
            <DialogDescription>
              {scenarioDialog?.mode === "create"
                ? "Le nouveau scénario reprend les lignes et les valeurs du scénario sélectionné."
                : scenarioDialog?.mode === "delete"
                  ? `Le scénario ${scenario?.code} et toutes ses lignes seront supprimés de ce brouillon.`
                  : "Le code identifie le scénario ; le nom de la feuille exportée en dérive."}
            </DialogDescription>
          </DialogHeader>
          {scenarioDialog?.mode !== "delete" && (
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1">
                <label htmlFor="mrr-scenario-code" className="text-xs font-medium text-ink-2">
                  Code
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
                  Nom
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
              Annuler
            </Button>
            <Button
              variant={scenarioDialog?.mode === "delete" ? "destructive" : "default"}
              disabled={
                busy || (scenarioDialog?.mode !== "delete" && (!scenarioCode.trim() || !scenarioLabel.trim()))
              }
              onClick={saveScenario}
            >
              {scenarioDialog?.mode === "delete" ? "Supprimer" : "Enregistrer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
