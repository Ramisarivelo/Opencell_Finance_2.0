"use client";
import { useEffect, useRef, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { frDate, frMoney } from "@/lib/core/format";
import { D } from "@/lib/core/money";
import { downloadWorkbook, newWorkbook } from "@/lib/excel/workbook";
import {
  overdueState,
  previewOverduePublication,
  publishOverdue,
  saveOverdue,
  verifyOverduePublication,
} from "./actions";
import { legacyRecord } from "./edits";
import { expectedDate } from "./rules";

export function OverdueWorkspace() {
  const [state, setState] = useState<Awaited<ReturnType<typeof overdueState>> | null>(null);
  const [dates, setDates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [filter, setFilter] = useState("");
  const [days, setDays] = useState(60);
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewOverduePublication>> | null>(null);
  const runId = useRef<string | undefined>(undefined);
  const stop = useRef(false);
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
  useEffect(() => {
    overdueState()
      .then(setState)
      .catch((e) => setError(e.message));
    return () => {
      stop.current = true;
    };
  }, []);
  async function extract() {
    stop.current = false;
    while (!stop.current) {
      const response = await fetch("/api/overdue/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: runId.current }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      runId.current = result.id;
      setProgress(`${result.scanned} factures parcourues · ${result.done}/${result.total} détaillées`);
      if (result.complete) {
        runId.current = undefined;
        setState(await overdueState());
        setDates({});
        setProgress("Extraction complète.");
        break;
      }
    }
  }
  const frame = state?.restored?.frame ?? [];
  const invoices = [...new Map(frame.map((row) => [row.invoiceId, row])).values()];
  const visible = invoices.filter((r) =>
    `${r.customer} ${r.invoiceNumber}`.toLowerCase().includes(filter.toLowerCase()),
  );
  const balances = state?.extraction?.snapshot.balances ?? [];
  const currencyTotals = new Map<string, InstanceType<typeof D>>();
  for (const b of balances)
    currencyTotals.set(b.currency, (currencyTotals.get(b.currency) ?? new D(0)).plus(b.remaining));
  return (
    <div className="space-y-6">
      <PageHeader
        title="Factures en retard"
        description="Dates de règlement attendues, historique et publication SharePoint / Power BI."
        actions={
          <Button
            disabled={
              busy ||
              (!state?.setup.pennylane.configured && !state?.setup.fixture) ||
              Object.keys(dates).length > 0
            }
            onClick={() => run(extract)}
          >
            {runId.current ? "Reprendre l’extraction" : "Extraire depuis Pennylane"}
          </Button>
        }
      />
      {state?.setup.pennylane.error && <p className="glass p-4">{state.setup.pennylane.error}</p>}
      {error && (
        <p role="alert" className="glass p-4 text-destructive">
          {error}
        </p>
      )}
      {progress && (
        <output className="block text-sm">
          {progress}{" "}
          {busy && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                stop.current = true;
              }}
            >
              Arrêter après ce lot
            </Button>
          )}
        </output>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        <KpiCard label="Factures échues" value={String(invoices.length)} />
        <KpiCard label="Dates en attente d’enregistrement" value={String(Object.keys(dates).length)} />
        {[...currencyTotals].map(([currency, value]) => (
          <KpiCard key={currency} label={`Solde restant · ${currency}`} value={frMoney(value)} />
        ))}
      </div>
      <div className="glass flex flex-wrap items-center gap-3 p-4">
        <Input
          aria-label="Rechercher"
          className="max-w-xs"
          placeholder="Client ou facture"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <Input
          aria-label="Délai en jours"
          className="w-24"
          type="number"
          min={0}
          max={730}
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        />
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (!Number.isInteger(days) || days < 0 || days > 730) {
              setError("Délai attendu : 0 à 730 jours.");
              return;
            }
            setDates({
              ...dates,
              ...Object.fromEntries(visible.map((r) => [r.invoiceId, expectedDate(r.dueDate, days)])),
            });
          }}
        >
          Appliquer échéance + jours aux factures visibles
        </Button>
        <Button
          disabled={busy || !state?.extraction}
          onClick={() =>
            run(async () => {
              if (state?.extraction && state.restored) {
                setState(await saveOverdue(state.extraction.id, dates, state.restored.revisions));
                setDates({});
              }
            })
          }
        >
          Enregistrer les dates
        </Button>
        <Button
          variant="outline"
          disabled={busy || !frame.length}
          onClick={() =>
            run(async () => {
              const book = await newWorkbook();
              const sheet = book.addWorksheet("overdue_invoices");
              const records = frame.map((r) =>
                legacyRecord({ ...r, expectedDate: dates[r.invoiceId] ?? r.expectedDate }),
              );
              const headers = Object.keys(records[0]);
              sheet.addRow(headers);
              for (const r of records) sheet.addRow(headers.map((h) => r[h]));
              await downloadWorkbook(book, "Factures-en-retard.xlsx");
            })
          }
        >
          Exporter Excel
        </Button>
      </div>
      <div className="glass overflow-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              {["Facture", "Client", "Échéance", "Solde restant", "Retard", "Paiement attendu"].map((h) => (
                <th key={h} className="p-3 text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.invoiceId} className="border-t">
                <td className="p-3">{r.invoiceNumber}</td>
                <td>{r.customer}</td>
                <td>{frDate(r.dueDate)}</td>
                <td className="figure">
                  {frMoney(balances.find((b) => b.invoiceId === r.invoiceId)?.remaining)} {r.currency}
                </td>
                <td>{r.agingBucket}</td>
                <td className="p-2">
                  <Input
                    aria-label={`Paiement ${r.invoiceNumber}`}
                    disabled={busy}
                    type="date"
                    value={dates[r.invoiceId] ?? r.expectedDate}
                    onChange={(e) => setDates({ ...dates, [r.invoiceId]: e.target.value })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!invoices.length && (
          <p className="p-8 text-center text-muted-foreground">Aucune extraction complète disponible.</p>
        )}
      </div>
      <div className="glass space-y-3 p-5">
        <h2 className="font-semibold">Publication SharePoint → Power BI</h2>
        <p className="text-sm">
          {state?.setup.publication.reason ??
            state?.setup.publication.sourceUrl ??
            "Destination découverte depuis Power BI"}
        </p>
        <p className="text-sm">État : {state?.publication?.status ?? "Aucune publication"}</p>
        <div className="flex gap-3">
          <Button
            disabled={
              busy || !state?.setup.publication.enabled || !frame.length || Object.keys(dates).length > 0
            }
            onClick={() =>
              run(async () => {
                if (state?.extraction) setPreview(await previewOverduePublication(state.extraction.id));
              })
            }
          >
            Préparer l’aperçu
          </Button>
          <Button
            variant="outline"
            disabled={busy || !state?.publication}
            onClick={() => run(async () => setState(await verifyOverduePublication()))}
          >
            Vérifier Power BI
          </Button>
        </div>
      </div>
      <details className="glass p-4">
        <summary>Historique et rapprochement</summary>
        {state?.restored?.report.map((r) => (
          <p key={r.invoiceId} className="mt-2 text-sm">
            {r.invoiceNumber} · {r.status} · {r.reason}
          </p>
        ))}
        {state?.history.map((h) => (
          <p key={h.id} className="mt-2 text-sm">
            {h.invoiceNumber} · {h.previousDate} → {h.newDate} · {h.actor} · {h.changedAt}
          </p>
        ))}
      </details>
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-auto">
          <DialogHeader>
            <DialogTitle>Publier les dates enregistrées</DialogTitle>
            <DialogDescription>
              Le classeur SharePoint sera mis à jour, puis Power BI sera actualisé.
            </DialogDescription>
          </DialogHeader>
          <p className="break-all text-sm">{preview?.url}</p>
          <p className="text-sm">
            {preview?.counts.added_rows} ajouts · {preview?.counts.updated_rows} mises à jour ·{" "}
            {preview?.counts.unchanged_rows} lignes inchangées
          </p>
          <details>
            <summary>Détail des changements</summary>
            {preview?.preview.map((row) => (
              <p key={`${row.invoiceNumber}-${row.lineId}`} className="mt-2 text-sm">
                {row.invoiceNumber} · {row.action} : {row.oldDate ?? "Non renseignée"} → {row.newDate}
              </p>
            ))}
          </details>
          <Button
            disabled={busy}
            onClick={() =>
              run(async () => {
                if (preview && state?.extraction) {
                  setState(await publishOverdue(state.extraction.id, preview.etag, preview.fingerprint));
                  setPreview(null);
                }
              })
            }
          >
            Publier sur SharePoint et actualiser Power BI
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
