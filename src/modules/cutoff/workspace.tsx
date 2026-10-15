"use client";
import { useEffect, useRef, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addMonths, lastDay } from "@/lib/core/dates";
import { frMoney } from "@/lib/core/format";
import { downloadWorkbook } from "@/lib/excel/workbook";
import { cutoffState, saveCutoff, simulateCutoff } from "./actions";
import { detectTable } from "./core/detection";
import { checkBalance } from "./core/journal";
import { ACTION_CODES, type ActionCode, type Row } from "./core/types";
import { readUploadedWorkbook } from "./core/workbook-reader";
import { engines } from "./engines";
import { loadFaeWorkbook } from "./fae/import";

export function CutoffWorkspace() {
  const [action, setAction] = useState<ActionCode>("PCA");
  const [month, setMonth] = useState(addMonths(new Date().toISOString().slice(0, 7), -1));
  const [state, setState] = useState<Awaited<ReturnType<typeof cutoffState>> | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const extractionId = useRef<string | undefined>(undefined);
  const stopExtraction = useRef(false);
  async function extractPca() {
    stopExtraction.current = false;
    while (!stopExtraction.current) {
      const response = await fetch("/api/cutoff/pca", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month, id: extractionId.current }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      extractionId.current = result.id;
      setMessage(
        `Extraction PCA : ${result.invoices} factures · ${result.phase === "listing" ? "lecture de la liste" : "lecture des lignes"}`,
      );
      if (result.complete) {
        const extracted: Row[] = [];
        let offset: number | null = 0;
        while (offset !== null) {
          const page: Response = await fetch(
            `/api/cutoff/pca?id=${encodeURIComponent(result.id)}&offset=${offset}`,
          );
          const body: { rows: Row[]; next: number | null; error?: string } = await page.json();
          if (!page.ok) throw new Error(body.error);
          extracted.push(...body.rows);
          offset = body.next;
        }
        setRows(extracted);
        setDirty(true);
        extractionId.current = undefined;
        setMessage(`${extracted.length} lignes PCA extraites. ${result.warnings.join(" · ")}`);
        break;
      }
    }
  }
  const engine = engines[action];
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    setState(null);
    setRows([]);
    setError("");
    extractionId.current = undefined;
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
  }, [action, month]);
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
  function edit(index: number, key: string, value: string) {
    setRows(
      rows.map((r, i) =>
        i === index ? (engine.onEdit?.(r, { ...r, [key]: value }) ?? { ...r, [key]: value }) : r,
      ),
    );
    setDirty(true);
  }
  async function save() {
    const next = await saveCutoff(action, month, state?.revision ?? 0, rows);
    setState((s) => (s ? { ...s, revision: next.revision } : s));
    setDirty(false);
    setMessage("Brouillon enregistré.");
  }
  return (
    <div className="space-y-6">
      <PageHeader
        title="Écritures de cut-off"
        description="Préparez, contrôlez et exportez vos écritures de clôture."
        actions={
          <Button disabled={busy || !state} onClick={() => run(save)}>
            Enregistrer le brouillon
          </Button>
        }
      />
      <div className="glass flex flex-wrap items-center gap-3 p-4">
        {ACTION_CODES.map((a) => (
          <Button
            key={a}
            disabled={busy || dirty}
            variant={a === action ? "default" : "outline"}
            onClick={() => setAction(a)}
          >
            {a}
          </Button>
        ))}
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
        <span className="text-sm text-muted-foreground">Pennylane : lecture seule · simulation</span>
      </div>
      {action === "PCA" && (
        <div className="flex gap-3">
          <Button
            variant="outline"
            disabled={busy || dirty || rows.length > 0}
            onClick={() => run(extractPca)}
          >
            {extractionId.current ? "Reprendre l’extraction PCA" : "Extraire les PCA depuis Pennylane"}
          </Button>
          {busy && (
            <Button
              variant="outline"
              onClick={() => {
                stopExtraction.current = true;
              }}
            >
              Arrêter après ce lot
            </Button>
          )}
        </div>
      )}
      {dirty && (
        <p className="text-sm text-brand-text">
          Modifications non enregistrées. Enregistrez avant de changer de période.
        </p>
      )}
      {(error || calculationError) && (
        <div role="alert" className="glass p-4 text-destructive">
          {error || calculationError}
        </div>
      )}
      {message && <output className="glass block p-4">{message}</output>}
      <div className="grid gap-4 md:grid-cols-3">
        {totals.items.map((t) => (
          <KpiCard key={t.key} label={t.label} value={frMoney(t.value)} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setRows([...rows, engine.newRow()]);
            setDirty(true);
          }}
        >
          Ajouter une ligne
        </Button>
        <label htmlFor="cutoff-file" className="text-sm">
          Importer Excel / CSV
          <Input
            id="cutoff-file"
            type="file"
            accept=".xlsx,.xlsm,.csv"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file)
                run(async () => {
                  const book = await readUploadedWorkbook(await file.arrayBuffer(), file.name);
                  let imported: Row[];
                  if (action === "FAE") imported = loadFaeWorkbook(book).rows;
                  else {
                    if (!engine.importSpec || !engine.importRows) throw new Error("Import indisponible.");
                    const detection = detectTable(book, engine.importSpec);
                    const outcome = engine.importRows(detection, { vat: state?.vat });
                    imported = outcome.rows;
                    setMessage(outcome.warnings.join(" · "));
                  }
                  setRows([...rows, ...imported]);
                  setDirty(true);
                });
            }}
          />
        </label>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            run(async () =>
              downloadWorkbook(
                await engine.exportWorkbook({
                  computed,
                  statuses: validation.statuses,
                  journal,
                  variant: "input",
                  context,
                  customColumns: [],
                }),
                `${action}-${month}-saisie.xlsx`,
              ),
            )
          }
        >
          Exporter la saisie
        </Button>
        <Button
          disabled={busy || !journal.exportAllowed || !balance.balanced || !journal.lines.length}
          onClick={() =>
            run(async () =>
              downloadWorkbook(
                await engine.exportWorkbook({
                  computed,
                  statuses: validation.statuses,
                  journal,
                  variant: "both",
                  context,
                  customColumns: [],
                }),
                `${action}-${month}.xlsx`,
              ),
            )
          }
        >
          Exporter l’écriture
        </Button>
        <Button
          variant="outline"
          disabled={busy || dirty || !journal.exportAllowed || !journal.lines.length}
          onClick={() => run(async () => setMessage((await simulateCutoff(action, month)).message))}
        >
          Simuler dans Pennylane
        </Button>
      </div>
      <div className="glass overflow-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className="p-3">Statut</th>
              {engine.columns.map((c) => (
                <th className="whitespace-nowrap p-3 text-left" key={c.key}>
                  {c.label ?? c.key}
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {computed.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: grille contrôlée sans état local dans les cellules, ordre métier conservé.
              <tr key={i} className="border-t">
                <td className="px-3 text-xs">{validation.statuses[i]}</td>
                {engine.columns.map((c) => (
                  <td className="p-1" key={c.key}>
                    {c.calculated || c.readOnly ? (
                      <span className="figure px-2">{row[c.key] ?? "—"}</span>
                    ) : (
                      <Input
                        aria-label={`${c.label ?? c.key}, ligne ${i + 1}`}
                        className="min-w-32"
                        disabled={busy}
                        value={rows[i]?.[c.key] ?? ""}
                        placeholder={c.placeholder}
                        onChange={(e) => edit(i, c.key, e.target.value)}
                      />
                    )}
                  </td>
                ))}
                <td>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setRows(rows.filter((_, n) => n !== i));
                      setDirty(true);
                    }}
                  >
                    Supprimer
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-8 text-center text-muted-foreground">
            Aucune ligne. Importez un fichier ou ajoutez une ligne de {action}.
          </p>
        )}
      </div>
      <div className="glass p-4">
        <h2 className="font-semibold">Contrôles et équilibre</h2>
        <p className="figure mt-2">
          Débit {frMoney(balance.totalDebit)} · Crédit {frMoney(balance.totalCredit)} · Écart{" "}
          {frMoney(balance.difference)}
        </p>
        {validation.problems.map((p) => (
          <p
            key={`${p.line}-${p.code}-${p.message}`}
            className={`mt-2 text-sm ${p.severity === "bloquant" ? "text-destructive" : "text-muted-foreground"}`}
          >
            Ligne {p.line} · {p.code} · {p.message}
          </p>
        ))}
      </div>
      <details className="glass overflow-auto p-4">
        <summary>Aperçu de l’écriture ({journal.lines.length} lignes)</summary>
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr>
              {["Date", "Compte", "Libellé", "Débit", "Crédit", "Analytique"].map((h) => (
                <th key={h} className="p-2 text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {journal.lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Read-only journal rows have no component state or unique invoice identifier.
              <tr key={i} className="border-t">
                <td className="p-2">{l.date}</td>
                <td>{l.account}</td>
                <td>{l.lineLabel}</td>
                <td className="figure">{frMoney(l.debit)}</td>
                <td className="figure">{frMoney(l.credit)}</td>
                <td>{l.category}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
