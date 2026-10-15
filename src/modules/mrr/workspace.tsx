"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { addMonths } from "@/lib/core/dates";
import { frMoney, frMonth } from "@/lib/core/format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { checkVersion } from "./engine/controls";
import { type EditRequest, type NewLineDraft, planEdit } from "./engine/edit";
import { VERSION_STATUS_LABELS } from "./engine/model";
import { breakdownSeries, computeScenario, fiscalYears, yearKpis } from "./engine/scenario";
import { FREQUENCIES, FREQUENCY_LABELS, type MovementType } from "./engine/schema";
import {
  editMrr,
  initializeMrr,
  manageMrr,
  mrrState,
  refreshMrrActuals,
  validateMrr,
} from "./server/actions";
import { exportMrr, importMrr } from "./workbook";

type State = Awaited<ReturnType<typeof mrrState>>;
const selectClass = "h-9 rounded-md border border-input bg-background px-3 text-sm";
const cellClass = "px-3 py-2 border-b text-left whitespace-nowrap";
const emptyLine: NewLineDraft = {
  client: "",
  projectCode: "",
  product: "",
  frequency: "Monthly",
  vatPercent: null,
};

export function MrrWorkspace() {
  const [state, setState] = useState<State>({ summaries: [], data: null, changes: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scenarioId, setScenarioId] = useState("");
  const [year, setYear] = useState(new Date().getFullYear());
  const [tab, setTab] = useState("dashboard");
  const [dialog, setDialog] = useState<"create" | "edit" | "attributes" | "scenario" | "ps" | null>(null);
  const [closing, setClosing] = useState(addMonths(new Date().toISOString().slice(0, 7), -1));
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<"level" | MovementType>("level");
  const [action, setAction] = useState<"add" | "modify" | "cancel">("add");
  const [lineId, setLineId] = useState("");
  const [draft, setDraft] = useState<NewLineDraft>(emptyLine);
  const [month, setMonth] = useState("");
  const [amount, setAmount] = useState("");
  const [scope, setScope] = useState<"future" | "month" | "period">("future");
  const [endMonth, setEndMonth] = useState("");
  const [rename, setRename] = useState(false);
  const [code, setCode] = useState("");
  const [scenarioLabel, setScenarioLabel] = useState("");
  const [psId, setPsId] = useState<string | undefined>();
  async function run(work: () => Promise<State>) {
    setBusy(true);
    setError("");
    try {
      const next = await work();
      setState(next);
      if (next.data && !next.data.scenarios.some((s) => s.id === scenarioId))
        setScenarioId(next.data.scenarios[0]?.id ?? "");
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
  useEffect(() => {
    let active = true;
    mrrState()
      .then((next) => {
        if (active) {
          setState(next);
          setScenarioId(next.data?.scenarios[0]?.id ?? "");
        }
      })
      .catch((e) => {
        if (active) setError(String(e.message));
      });
    return () => {
      active = false;
    };
  }, []);
  const data = state.data;
  const scenario = data?.scenarios.find((s) => s.id === scenarioId) ?? data?.scenarios[0];
  const lines = data?.lines.filter((l) => l.scenarioId === scenario?.id) ?? [];
  const ps = data?.ps.filter((p) => p.scenarioId === scenario?.id) ?? [];
  const computed = data ? computeScenario(lines, data.horizon, data.closingMonth, scenario?.code) : null;
  const years = data ? fiscalYears(data.horizon) : [];
  const selectedYear = years.includes(year) ? year : years[0];
  const kpis = computed ? yearKpis(computed, ps, selectedYear) : null;
  const controls = data ? checkVersion(data) : null;
  const archived = data?.version.status === "ARCHIVED";
  function openEdit(type: "level" | MovementType, id = "", at?: string, existing = false) {
    setKind(type);
    setLineId(id);
    setMonth(at ?? (data ? addMonths(data.closingMonth, 1) : ""));
    setAmount("");
    setDraft(emptyLine);
    setAction(existing ? "modify" : "add");
    setScope("future");
    setDialog("edit");
  }
  const request: EditRequest =
    kind === "level"
      ? {
          kind: "level",
          lineId: lineId || null,
          newLine: lineId ? undefined : draft,
          month,
          value: amount,
          scope,
          endMonth: scope === "period" ? endMonth : null,
        }
      : {
          kind: "movement",
          action,
          type: kind,
          lineId: lineId || null,
          newLine: lineId ? undefined : draft,
          month,
          amount: action === "cancel" ? undefined : amount,
          scope,
          endMonth: scope === "period" ? endMonth : null,
        };
  let preview = "";
  if (dialog === "edit" && data && scenario)
    try {
      preview = planEdit(
        { lines, scenarioId: scenario.id, horizon: data.horizon, closingMonth: data.closingMonth },
        request,
      ).summary;
    } catch (e) {
      preview = e instanceof Error ? e.message : "Saisie incomplète";
    }
  const identityFields = (
    <div className="grid grid-cols-2 gap-3">
      {(["client", "projectCode", "product"] as const).map((key) => (
        <label htmlFor={`mrr-${key}`} key={key} className="space-y-1 text-sm">
          {{ client: "Client", projectCode: "Long Code", product: "Produit / sous-catégorie" }[key]}
          <Input
            id={`mrr-${key}`}
            value={draft[key]}
            onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
          />
        </label>
      ))}
      <label className="space-y-1 text-sm">
        TVA
        <select
          className={`${selectClass} w-full`}
          value={draft.vatPercent ?? ""}
          onChange={(e) =>
            setDraft({ ...draft, vatPercent: e.target.value === "" ? null : (e.target.value as "0" | "20") })
          }
        >
          <option value="">À compléter</option>
          <option value="0">0 %</option>
          <option value="20">20 %</option>
        </select>
      </label>
    </div>
  );
  async function saveDialog() {
    let ok = false;
    if (dialog === "create")
      ok = await run(async () => initializeMrr(closing, file ? await importMrr(file, closing) : undefined));
    if (data && scenario) {
      if (dialog === "attributes")
        ok = await run(() =>
          editMrr(data.version.id, data.version.revision, scenario.id, {
            kind: "attributes",
            lineId,
            update: draft,
          }),
        );
      if (dialog === "edit")
        ok = await run(() => editMrr(data.version.id, data.version.revision, scenario.id, request));
      if (dialog === "scenario")
        ok = await run(() =>
          manageMrr(data.version.id, data.version.revision, {
            action: rename ? "scenario-rename" : "scenario-create",
            id: scenario.id,
            code,
            label: scenarioLabel,
            copyFrom: scenario.id,
          }),
        );
      if (dialog === "ps")
        ok = await run(() =>
          manageMrr(data.version.id, data.version.revision, {
            action: "ps-save",
            id: psId,
            scenarioId: scenario.id,
            ...draft,
            month,
            amount,
          }),
        );
    }
    if (ok) setDialog(null);
  }
  return (
    <div className="space-y-6">
      <PageHeader
        title="Créer / gérer mon MRR"
        description="Pilotez vos prévisions, des mouvements mensuels au revenu annuel."
        actions={
          <Button disabled={busy} onClick={() => setDialog("create")}>
            Nouveau MRR
          </Button>
        }
      />
      {error && (
        <div role="alert" className="rounded-lg border border-destructive p-4 text-destructive">
          {error}
        </div>
      )}
      <div className="glass flex flex-wrap items-center gap-3 p-4">
        <select
          aria-label="Version MRR"
          className={selectClass}
          value={data?.version.id ?? ""}
          disabled={busy}
          onChange={(e) => run(() => mrrState(e.target.value))}
        >
          <option value="" disabled>
            Choisir une version
          </option>
          {state.summaries.flatMap((s) =>
            s.versions.map((v) => (
              <option key={v.id} value={v.id}>
                {frMonth(s.closingMonth)} · v{v.number} · {VERSION_STATUS_LABELS[v.status]}
              </option>
            )),
          )}
        </select>
        {data && (
          <>
            <select
              aria-label="Scénario"
              className={selectClass}
              value={scenario?.id ?? ""}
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
              className={selectClass}
              value={selectedYear}
              onChange={(e) => setYear(Number(e.target.value))}
            >
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
            <Badge variant={data.version.status === "VALIDATED" ? "success" : "warning"}>
              {VERSION_STATUS_LABELS[data.version.status]}
            </Badge>
            <span className="text-xs text-muted-foreground">
              Réel verrouillé jusqu’à {frMonth(data.closingMonth)}
            </span>
          </>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run(() => mrrState(data?.version.id))}
        >
          Recharger
        </Button>
      </div>
      {!data && (
        <div className="glass p-10 text-center">
          <h2 className="text-lg font-semibold">Votre premier MRR</h2>
          <p className="mt-2 text-muted-foreground">
            Actualisez Fact_Revenue dans Sources de données, puis initialisez un MRR ou importez votre
            classeur.
          </p>
        </div>
      )}
      {data && computed && kpis && (
        <>
          <div className="flex flex-wrap gap-2">
            {[
              ["dashboard", "Tableau de bord"],
              ["detail", "Décomposition"],
              ["movements", "Mouvements mensuels"],
              ["ps", "Professional Services"],
              ["history", "Historique et contrôles"],
            ].map(([key, title]) => (
              <Button key={key} variant={tab === key ? "default" : "outline"} onClick={() => setTab(key)}>
                {title}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy || archived}
              onClick={() => {
                setRename(false);
                setCode("");
                setScenarioLabel("");
                setDialog("scenario");
              }}
            >
              Ajouter un scénario
            </Button>
            <Button
              variant="outline"
              disabled={busy || archived}
              onClick={() => {
                setRename(true);
                setCode(scenario?.code ?? "");
                setScenarioLabel(scenario?.label ?? "");
                setDialog("scenario");
              }}
            >
              Renommer
            </Button>
            <Button
              variant="outline"
              disabled={busy || data.version.status !== "DRAFT"}
              onClick={() => run(() => refreshMrrActuals(data.version.id, data.version.revision))}
            >
              Actualiser les réels
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={async () => {
                try {
                  await downloadWorkbook(
                    await exportMrr(data),
                    `MRR-${data.closingMonth}-v${data.version.number}.xlsx`,
                  );
                } catch (e) {
                  toast.error(String(e));
                }
              }}
            >
              Exporter le classeur
            </Button>
            <Button
              disabled={busy || data.version.status !== "DRAFT" || !controls?.valid}
              onClick={() => run(() => validateMrr(data.version.id, data.version.revision))}
            >
              Valider cette version
            </Button>
          </div>
          {data.version.status === "VALIDATED" && (
            <p className="text-sm text-muted-foreground">
              La prochaine modification crée un nouveau brouillon ; cette version reste figée.
            </p>
          )}
          {tab === "dashboard" && (
            <>
              <div className="grid grid-cols-2 gap-4 xl:grid-cols-6">
                {(
                  [
                    ["MRR fin d’année", kpis.endMrr, "level"],
                    ["New Business", kpis.newMrr.total, "New"],
                    ["Upsell", kpis.upsell.total, "Upsell"],
                    ["Downsell", kpis.downsell.total, "Downsell"],
                    ["Churn", kpis.churn.total, "Churn"],
                  ] as const
                ).map(([title, value, type]) => (
                  <button
                    type="button"
                    key={title}
                    className="text-left"
                    disabled={archived || busy}
                    onClick={() => openEdit(type)}
                  >
                    <KpiCard label={title} value={frMoney(value)} context="Modifier une ligne" interactive />
                  </button>
                ))}
                <KpiCard
                  label="Revenue"
                  value={frMoney(kpis.revenue.total.total)}
                  context={`Réel ${frMoney(kpis.revenue.total.actual)} · Prévision ${frMoney(kpis.revenue.total.forecast)}`}
                />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <KpiCard label="Licensing" value={frMoney(kpis.revenue.licensing.total)} />
                <button type="button" className="text-left" onClick={() => setTab("ps")}>
                  <KpiCard
                    label="Professional Services"
                    value={frMoney(kpis.revenue.ps.total)}
                    interactive
                    context="Voir et modifier les prestations"
                  />
                </button>
              </div>
              <div className="glass overflow-auto p-4">
                <h2 className="mb-4 font-semibold">Pont du MRR par mois</h2>
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {["Mois", "Nature", "Ouverture", "New", "Upsell", "Downsell", "Churn", "Clôture"].map(
                        (h) => (
                          <th key={h} className={cellClass}>
                            {h}
                          </th>
                        ),
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {kpis.months.map((b) => (
                      <tr key={b.month}>
                        <td className={cellClass}>{frMonth(b.month)}</td>
                        <td className={cellClass}>{b.actual ? "Réel 🔒" : "Prévision"}</td>
                        {[b.opening, b.newMrr, b.upsell, b.downsell, b.churn, b.closing].map((v, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: ordre fixe des six indicateurs comptables.
                          <td key={i} className={`${cellClass} figure text-right`}>
                            {frMoney(v)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {tab === "detail" && (
            <div className="space-y-4">
              <Button disabled={archived || busy} onClick={() => openEdit("level")}>
                Ajouter une ligne
              </Button>
              <div className="glass overflow-auto p-4">
                <h2 className="mb-3 font-semibold">Décomposition cumulée</h2>
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      {["Mois", "Carry-over", "New", "Upsell", "Downsell", "Churn", "MRR"].map((h) => (
                        <th key={h} className={cellClass}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {breakdownSeries(computed, selectedYear).map((b) => (
                      <tr key={b.month}>
                        <td className={cellClass}>{frMonth(b.month)}</td>
                        {[b.carryOver, b.newMrr, b.upsell, b.downsell, b.churn, b.closing].map((v, i) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: Fixed ordered metric columns never reorder.
                          <td key={i} className={cellClass}>
                            <button
                              type="button"
                              disabled={b.actual || archived}
                              onClick={() =>
                                openEdit(
                                  (["level", "New", "Upsell", "Downsell", "Churn", "level"] as const)[i],
                                  "",
                                  b.month,
                                )
                              }
                              className="figure underline decoration-dotted disabled:no-underline"
                            >
                              {frMoney(v)}
                            </button>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="glass overflow-auto p-4">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className={cellClass}>Client / Projet / Produit</th>
                      <th className={cellClass}>Fréquence</th>
                      {computed.months
                        .filter((m) => m.startsWith(String(selectedYear)))
                        .map((m) => (
                          <th key={m} className={cellClass}>
                            {frMonth(m)}
                          </th>
                        ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => (
                      <tr key={l.id}>
                        <td className={cellClass}>
                          {l.client}
                          <br />
                          <span className="text-xs text-muted-foreground">
                            {l.projectCode} · {l.product}
                          </span>
                          <br />
                          <button
                            type="button"
                            disabled={busy || archived}
                            className="text-xs underline"
                            onClick={() => {
                              setLineId(l.id);
                              setDraft({
                                client: l.client,
                                projectCode: l.projectCode,
                                product: l.product,
                                frequency: l.frequency,
                                vatPercent: l.vatPercent,
                              });
                              setDialog("attributes");
                            }}
                          >
                            Modifier les informations
                          </button>
                        </td>
                        <td className={cellClass}>{FREQUENCY_LABELS[l.frequency]}</td>
                        {computed.months
                          .filter((m) => m.startsWith(String(selectedYear)))
                          .map((m) => (
                            <td key={m} className={cellClass}>
                              <button
                                type="button"
                                disabled={m <= data.closingMonth || archived}
                                onClick={() => openEdit("level", l.id, m)}
                                className="figure underline decoration-dotted disabled:no-underline"
                              >
                                {frMoney(l.values[m] ?? "0")}
                              </button>
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {tab === "movements" && (
            <div className="glass overflow-auto p-4">
              <Button disabled={busy || archived} onClick={() => openEdit("New")}>
                Ajouter un mouvement
              </Button>
              <table className="mt-4 w-full text-sm">
                <thead>
                  <tr>
                    {["Mois", "Client / Projet", "Produit", "Mouvement", "Montant", "Action"].map((h) => (
                      <th key={h} className={cellClass}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {computed.movements
                    .filter((m) => m.month.startsWith(String(selectedYear)))
                    .map((m) => (
                      <tr key={`${m.lineId}-${m.month}-${m.type}`}>
                        <td className={cellClass}>{frMonth(m.month)}</td>
                        <td className={cellClass}>
                          {m.client} · {m.projectCode}
                        </td>
                        <td className={cellClass}>{m.product}</td>
                        <td className={cellClass}>{m.type}</td>
                        <td className={`${cellClass} figure`}>{frMoney(m.amount)}</td>
                        <td className={cellClass}>
                          {m.actual ? (
                            "Réel verrouillé"
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={archived || busy}
                              onClick={() => openEdit(m.type, m.lineId, m.month, true)}
                            >
                              Modifier / annuler
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === "ps" && (
            <div className="glass overflow-auto p-4">
              <Button
                disabled={busy || archived}
                onClick={() => {
                  setPsId(undefined);
                  setDraft(emptyLine);
                  setAmount("");
                  setMonth(addMonths(data.closingMonth, 1));
                  setDialog("ps");
                }}
              >
                Ajouter une prestation
              </Button>
              <table className="mt-4 w-full text-sm">
                <tbody>
                  {ps.map((p) => (
                    <tr key={p.id}>
                      <td className={cellClass}>{p.client}</td>
                      <td className={cellClass}>
                        {p.projectCode} · {p.product}
                      </td>
                      <td className={cellClass}>{frMonth(p.month)}</td>
                      <td className={`${cellClass} figure`}>{frMoney(p.amount)}</td>
                      <td className={cellClass}>
                        {p.month <= data.closingMonth ? (
                          "Réel verrouillé"
                        ) : (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={archived || busy}
                              onClick={() => {
                                setPsId(p.id);
                                setDraft({
                                  client: p.client,
                                  projectCode: p.projectCode ?? "",
                                  product: p.product ?? "",
                                  frequency: "Monthly",
                                  vatPercent: p.vatPercent,
                                });
                                setAmount(p.amount);
                                setMonth(p.month);
                                setDialog("ps");
                              }}
                            >
                              Modifier
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={archived || busy}
                              onClick={() =>
                                run(() =>
                                  manageMrr(data.version.id, data.version.revision, {
                                    action: "ps-delete",
                                    id: p.id,
                                  }),
                                )
                              }
                            >
                              Supprimer
                            </Button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {tab === "history" && (
            <div className="space-y-4">
              <div className="glass p-4">
                <h2 className="font-semibold">Contrôles avant validation</h2>
                {controls?.controls.map((c) => (
                  <div key={c.code} className="border-b py-2">
                    <Badge variant={c.blocking ? "danger" : c.count ? "warning" : "success"}>{c.count}</Badge>{" "}
                    {c.label}
                    {c.count > 0 && (
                      <p className="text-sm text-muted-foreground">
                        {c.action} {c.details.join(" ; ")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <div className="glass p-4">
                <h2 className="font-semibold">Journal des modifications</h2>
                {state.changes.map((c) => (
                  <div key={c.id} className="border-b py-3 text-sm">
                    <p>{c.summary}</p>
                    <p className="text-muted-foreground">
                      v{c.versionNumber} · {c.actor} · {new Date(c.at).toLocaleString("fr-FR")}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>
              {dialog === "create"
                ? "Nouveau MRR"
                : dialog === "scenario"
                  ? "Personnaliser le scénario"
                  : dialog === "ps"
                    ? "Professional Services"
                    : kind === "level"
                      ? "Modifier le MRR"
                      : `${kind} — mouvement MRR`}
            </DialogTitle>
            <DialogDescription>
              {dialog === "create"
                ? "Import v6 / MRR Input 3.0 ou initialisation depuis Fact_Revenue. Les mois réels seront alignés sur les factures."
                : "Les modifications sont tracées et synchronisées dans toutes les vues."}
            </DialogDescription>
          </DialogHeader>
          {dialog === "create" && (
            <>
              <label htmlFor="mrr-closing">
                Mois de clôture
                <Input
                  id="mrr-closing"
                  type="month"
                  value={closing}
                  onChange={(e) => setClosing(e.target.value)}
                />
              </label>
              <label htmlFor="mrr-file">
                Classeur facultatif
                <Input
                  id="mrr-file"
                  type="file"
                  accept=".xlsx,.xlsm"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </>
          )}
          {dialog === "scenario" && (
            <>
              <Input
                aria-label="Code"
                placeholder="Code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <Input
                aria-label="Libellé"
                placeholder="Libellé"
                value={scenarioLabel}
                onChange={(e) => setScenarioLabel(e.target.value)}
              />
              {!rename && <p className="text-sm">Le nouveau scénario reprend le scénario sélectionné.</p>}
            </>
          )}
          {dialog === "edit" && (
            <>
              <select
                aria-label="Ligne MRR"
                className={selectClass}
                value={lineId}
                onChange={(e) => setLineId(e.target.value)}
              >
                <option value="">Nouvelle ligne</option>
                {lines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.client} · {l.projectCode} · {l.product}
                  </option>
                ))}
              </select>
              {!lineId && (
                <>
                  {identityFields}
                  <select
                    aria-label="Fréquence"
                    className={selectClass}
                    value={draft.frequency}
                    onChange={(e) =>
                      setDraft({ ...draft, frequency: e.target.value as NewLineDraft["frequency"] })
                    }
                  >
                    {FREQUENCIES.map((f) => (
                      <option key={f} value={f}>
                        {FREQUENCY_LABELS[f]}
                      </option>
                    ))}
                  </select>
                </>
              )}
              {kind !== "level" && (
                <select
                  aria-label="Action"
                  className={selectClass}
                  value={action}
                  onChange={(e) => setAction(e.target.value as typeof action)}
                >
                  <option value="add">Ajouter</option>
                  <option value="modify">Modifier</option>
                  <option value="cancel">Annuler</option>
                </select>
              )}
            </>
          )}
          {dialog === "ps" && identityFields}
          {dialog === "attributes" && (
            <>
              {identityFields}
              <label htmlFor="mrr-frequency">Fréquence</label>
              <select
                id="mrr-frequency"
                className={selectClass}
                value={draft.frequency}
                onChange={(e) =>
                  setDraft({ ...draft, frequency: e.target.value as NewLineDraft["frequency"] })
                }
              >
                {FREQUENCIES.map((f) => (
                  <option key={f} value={f}>
                    {FREQUENCY_LABELS[f]}
                  </option>
                ))}
              </select>
              <p className="text-sm text-muted-foreground">
                L’identité d’une ligne portant des mois réels reste verrouillée.
              </p>
            </>
          )}
          {(dialog === "edit" || dialog === "ps") && (
            <>
              <label htmlFor="mrr-month">
                Mois d’effet
                <Input
                  id="mrr-month"
                  type="month"
                  min={data ? addMonths(data.closingMonth, 1) : undefined}
                  max={data?.horizon.end}
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                />
              </label>
              <label htmlFor="mrr-amount">
                {dialog === "ps"
                  ? "Montant HT"
                  : kind === "level"
                    ? "Nouveau MRR mensuel"
                    : "Montant signé cible (Downsell / Churn négatifs)"}
                <Input
                  id="mrr-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(",", "."))}
                />
              </label>
            </>
          )}
          {dialog === "edit" && (
            <>
              <select
                aria-label="Portée"
                className={selectClass}
                value={scope}
                onChange={(e) => setScope(e.target.value as typeof scope)}
              >
                <option value="future">Jusqu’à la fin de l’horizon</option>
                <option value="month">Ce mois uniquement</option>
                <option value="period">Sur une période</option>
              </select>
              {scope === "period" && (
                <Input
                  aria-label="Fin de période"
                  type="month"
                  value={endMonth}
                  onChange={(e) => setEndMonth(e.target.value)}
                />
              )}
              <p className="rounded-md bg-muted p-3 text-sm">{preview}</p>
            </>
          )}
          <Button disabled={busy} onClick={saveDialog}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
