"use client";
import { Download, FileSpreadsheet, Plus, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader, SectionTitle } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { addMonths, lastDay } from "@/lib/core/dates";
import { frMoney } from "@/lib/core/format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { cutoffState, saveCutoff, simulateCutoff } from "./actions";
import { checkBalance } from "./core/journal";
import { ACTION_CODES, type ActionCode, type Row } from "./core/types";
import { engines } from "./engines";
import { EntryPanel } from "./ui/entry-panel";
import { FaePanel } from "./ui/fae-panel";
import { FaeValidationCard } from "./ui/fae-validation";
import { CutoffGrid } from "./ui/grid";
import { PcaPanel } from "./ui/pca-panel";

const TAB_LABEL: Record<ActionCode, string> = {
  PCA: "PCA · Produits constatés d’avance",
  FAE: "FAE · Factures à établir",
  AAE: "AAE · Avoirs à établir",
};

type State = Awaited<ReturnType<typeof cutoffState>>;

export function CutoffWorkspace() {
  const [action, setAction] = useState<ActionCode>("PCA");
  const [month, setMonth] = useState(addMonths(new Date().toISOString().slice(0, 7), -1));
  const [state, setState] = useState<State | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const engine = engines[action];

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reload` relance volontairement le chargement.
  useEffect(() => {
    let active = true;
    setState(null);
    setRows([]);
    setError("");
    setBusy(true);
    cutoffState(action, month)
      .then((next) => {
        if (active) {
          setState(next);
          setRows(next.rows);
          setDirty(false);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [action, month, reload]);

  const context = { month, closingDate: lastDay(month), vat: state?.vat };
  let calculationError = "";
  let computed = rows;
  try {
    computed = engine.compute(rows, context);
  } catch (e) {
    calculationError = String(e);
  }
  const validation = engine.validate(computed, context);
  const journal = engine.buildJournal(computed, context, validation);
  const totals = engine.totals(computed);
  const balance = checkBalance(journal.lines);
  const canGenerate =
    !validation.hasBlocking && journal.exportAllowed && balance.balanced && journal.lines.length > 0;
  const generateHint = !rows.length
    ? "Ajoutez ou extrayez des lignes."
    : validation.hasBlocking
      ? "Corrigez les contrôles bloquants."
      : !journal.lines.length
        ? "Le brouillon ne produit aucune écriture."
        : !balance.balanced
          ? "L’écriture est déséquilibrée."
          : null;
  const entryHint =
    generateHint ?? ((state?.revision ?? 0) === 0 ? "Enregistrez d’abord le brouillon." : null);

  function edit(index: number, key: string, value: string) {
    setRows(rows.map((r, i) => (i === index ? { ...r, [key]: value } : r)));
    setDirty(true);
  }
  async function save() {
    const next = await saveCutoff(action, month, state?.revision ?? 0, rows);
    setState((s) => (s ? { ...s, revision: next.revision } : s));
    setDirty(false);
    toast.success("Brouillon enregistré.");
  }
  const exportBook = (variant: "input" | "both", file: string) =>
    run(async () =>
      downloadWorkbook(
        await engine.exportWorkbook({
          computed,
          statuses: validation.statuses,
          journal,
          variant,
          context,
          customColumns: [],
        }),
        file,
      ),
    );

  const pennylane = state?.pennylane;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Écritures de cut-off"
        description="Contrôlez les PCA, FAE et AAE du mois de clôture, puis générez les écritures dans Pennylane."
        actions={
          <Button disabled={busy || !state || !dirty} onClick={() => run(save)}>
            Enregistrer le brouillon
          </Button>
        }
      />
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center gap-4">
          <Tabs
            value={action}
            onValueChange={(value) => !dirty && !busy && setAction(value as ActionCode)}
            aria-label="Type d’écriture"
          >
            <TabsList>
              {ACTION_CODES.map((a) => (
                <TabsTrigger key={a} value={a} disabled={busy || dirty} title={TAB_LABEL[a]}>
                  {a}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <span className="hidden text-sm text-muted-foreground md:inline">
            {TAB_LABEL[action].split(" · ")[1]}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <Input
              aria-label="Mois de clôture"
              className="w-44"
              type="month"
              value={month}
              disabled={busy || dirty}
              onChange={(e) => {
                if (e.target.value) setMonth(e.target.value);
              }}
            />
            {pennylane &&
              (pennylane.writesEnabled ? (
                <Badge variant="danger">Pennylane : écriture activée</Badge>
              ) : (
                <Badge variant="warning" title="PENNYLANE_READ_ONLY / PENNYLANE_DRY_RUN">
                  <ShieldCheck strokeWidth={1.8} />
                  Pennylane : lecture seule · simulation
                </Badge>
              ))}
          </div>
        </CardContent>
      </Card>
      {dirty && (
        <p className="text-sm text-brand-text">
          Modifications non enregistrées. Enregistrez avant de changer de période ou de type.
        </p>
      )}
      {action === "PCA" && (
        <PcaPanel
          key={month}
          month={month}
          hasRows={rows.length > 0}
          disabled={busy || dirty || !state}
          onExtracted={(extracted) => {
            setRows(extracted);
            setDirty(true);
          }}
        />
      )}
      {action === "FAE" && (
        <FaePanel
          key={month}
          month={month}
          hasRows={rows.length > 0}
          disabled={busy || dirty || !state}
          onStart={(started) => {
            setRows(started);
            setDirty(true);
          }}
          onClear={() => {
            setRows([engine.newRow()]);
            setDirty(true);
          }}
        />
      )}
      {error || calculationError ? (
        <div role="alert" className="glass p-4 text-destructive">
          {error || calculationError}
        </div>
      ) : null}
      <div className="grid gap-4 md:grid-cols-3">
        {totals.items.map((t) => (
          <KpiCard key={t.key} label={t.label} value={frMoney(t.value)} />
        ))}
      </div>
      <Card size="sm" className="gap-0 py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
          <SectionTitle>
            Lignes {action} <span className="figure text-muted-foreground">({rows.length})</span>
          </SectionTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setRows([...rows, engine.newRow()]);
                setDirty(true);
              }}
            >
              <Plus strokeWidth={1.8} />
              Ajouter une ligne
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => exportBook("input", `${action}-${month}-saisie.xlsx`)}
            >
              <FileSpreadsheet strokeWidth={1.8} />
              Exporter la saisie
            </Button>
            <Button
              variant="outline"
              disabled={busy || !canGenerate}
              onClick={() => exportBook("both", `${action}-${month}.xlsx`)}
            >
              <Download strokeWidth={1.8} />
              Exporter l’écriture
            </Button>
            {action === "AAE" && (
              <Button
                variant="outline"
                disabled={busy || dirty || !canGenerate}
                onClick={() =>
                  run(async () => {
                    toast.success((await simulateCutoff(action, month)).message);
                  })
                }
              >
                Simuler (journal local)
              </Button>
            )}
          </div>
        </div>
        {rows.length > 0 ? (
          <CutoffGrid
            engine={engine}
            rows={rows}
            computed={computed}
            statuses={validation.statuses}
            disabled={busy}
            onEdit={edit}
            onDelete={(index) => {
              setRows(rows.filter((_, n) => n !== index));
              setDirty(true);
            }}
          />
        ) : (
          <p className="p-10 text-center text-muted-foreground">
            {state
              ? `Aucune ligne. Ajoutez une ligne de ${action}${action === "PCA" ? " ou extrayez les factures depuis Pennylane" : ""}.`
              : "Chargement…"}
          </p>
        )}
      </Card>
      <Card size="sm">
        <CardContent className="space-y-2">
          <SectionTitle>Contrôles et équilibre</SectionTitle>
          <p className="figure">
            Débit {frMoney(balance.totalDebit)} · Crédit {frMoney(balance.totalCredit)} · Écart{" "}
            {frMoney(balance.difference)}{" "}
            <Badge variant={balance.balanced ? "success" : "danger"}>
              {balance.balanced ? "Équilibrée" : "Déséquilibrée"}
            </Badge>
          </p>
          {totals.coherenceMessage && rows.length > 0 && (
            <p className={`text-sm ${totals.coherent ? "text-success" : "text-destructive"}`}>
              {totals.coherenceMessage}
            </p>
          )}
          {validation.problems.length === 0 && (
            <p className="text-sm text-muted-foreground">Aucun contrôle en alerte.</p>
          )}
          <div className="max-h-56 overflow-auto">
            {validation.problems.map((p) => (
              <p
                key={`${p.line}-${p.code}-${p.message}`}
                className={`mt-1 text-sm ${p.severity === "bloquant" ? "text-destructive" : "text-muted-foreground"}`}
              >
                Ligne {p.line} · {p.code} · {p.message}
              </p>
            ))}
          </div>
        </CardContent>
      </Card>
      {(action === "PCA" || action === "FAE") && (
        <EntryPanel
          type={action}
          month={month}
          dirty={dirty}
          canGenerate={canGenerate && (state?.revision ?? 0) > 0}
          generateHint={entryHint}
        />
      )}
      {action === "FAE" && (
        <FaeValidationCard
          month={month}
          revision={state?.revision ?? 0}
          dirty={dirty}
          canValidate={!validation.hasBlocking && journal.lines.length > 0 && (state?.revision ?? 0) > 0}
          hint={entryHint}
          current={state?.faeValidation ?? null}
          onValidated={() => setReload((n) => n + 1)}
        />
      )}
      <details className="glass overflow-auto p-4">
        <summary className="cursor-pointer">Aperçu de l’écriture ({journal.lines.length} lignes)</summary>
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr>
              {["Date", "Compte", "Libellé", "Débit", "Crédit", "Analytique"].map((h) => (
                <th key={h} className={`p-2 ${h === "Débit" || h === "Crédit" ? "text-right" : "text-left"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {journal.lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lignes d'aperçu en lecture seule, sans identifiant propre.
              <tr key={i} className="border-t">
                <td className="p-2">{l.date}</td>
                <td>{l.account}</td>
                <td>{l.lineLabel}</td>
                <td className="figure text-right">{frMoney(l.debit)}</td>
                <td className="figure text-right">{frMoney(l.credit)}</td>
                <td>{l.category ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
