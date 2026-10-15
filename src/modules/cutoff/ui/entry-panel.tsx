"use client";
import { CircleCheck, ExternalLink, FileJson2, RefreshCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { frDate, frMoney, frMonth } from "@/lib/core/format";
import { checkEntryAction, type EntryPreparation, prepareEntryAction, publishEntryAction } from "../actions";
import type { EntryCheck } from "../entry";

const MATCH_LABEL = { opencell: "Convention Opencell", libelle: "Libellé", compte: "Compte" } as const;

/**
 * Écriture Pennylane (PCA, FAE) : contrôle d'existence bloquant, génération avec
 * aperçu de la charge utile exacte, puis publication (ou simulation tant que les
 * garde-fous Pennylane interdisent l'écriture).
 */
export function EntryPanel({
  type,
  month,
  dirty,
  canGenerate,
  generateHint,
}: {
  type: "PCA" | "FAE";
  month: string;
  dirty: boolean;
  /** Le brouillon produit une écriture équilibrée sans contrôle bloquant. */
  canGenerate: boolean;
  generateHint: string | null;
}) {
  const [check, setCheck] = useState<EntryCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState<Extract<EntryPreparation, { status: "ready" }> | null>(null);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [dryRun, setDryRun] = useState<string | null>(null);
  const [publishing, setPublishing] = useState<{ label: string; percent: number | null } | null>(null);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setError("");
    try {
      setCheck(await checkEntryAction(type, month));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }, [type, month]);

  useEffect(() => {
    setCheck(null);
    setPrepared(null);
    setDryRun(null);
    void runCheck();
  }, [runCheck]);

  async function generate() {
    setWorking(true);
    setError("");
    setDryRun(null);
    try {
      const result = await prepareEntryAction(type, month);
      if (result.status === "blocked") {
        setCheck(result.check);
        toast.error("Génération bloquée : une écriture existe déjà pour cette clôture.");
      } else {
        setCheck(result.check);
        setPrepared(result);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  async function publish() {
    setWorking(true);
    setError("");
    setConfirm(false);
    try {
      for (;;) {
        const outcome = await publishEntryAction(type, month, true);
        if (outcome.status === "blocked") {
          setCheck(outcome.check);
          setPrepared(null);
          toast.error("Publication bloquée : une écriture existe déjà pour cette clôture.");
          return;
        }
        if (outcome.status === "dry_run") {
          setDryRun(outcome.reason);
          toast.success("Simulation enregistrée : aucune écriture n’a été envoyée à Pennylane.");
          return;
        }
        const p = outcome.progress;
        setPublishing({
          label: p.label ?? "Publication",
          percent: p.total > 0 ? Math.round((p.processed / p.total) * 100) : null,
        });
        if (outcome.status !== "in_progress") {
          toast.success(`Écriture ${type} publiée dans Pennylane (n° ${outcome.remoteId ?? "?"}).`);
          setPrepared(null);
          setPublishing(null);
          await runCheck();
          return;
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }

  const blocked = check?.blocked ?? false;
  const writes = prepared?.writesEnabled ?? false;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>Écriture Pennylane · {type}</CardTitle>
        <CardDescription>
          Contrôle de l’existant, génération de l’écriture de {frMonth(month, true)} puis publication. Journal
          SIT, compte {type === "PCA" ? "4871" : "4181 / 44587"}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {checking && !check && (
          <p className="text-sm text-muted-foreground">Contrôle des écritures existantes dans Pennylane…</p>
        )}
        {check && blocked && <BlockedAlert check={check} />}
        {check && !blocked && check.verified && check.existing.length === 0 && !check.resumable && (
          <p className="flex items-center gap-2 text-sm text-success">
            <CircleCheck className="size-4" strokeWidth={1.8} />
            Aucune écriture {type} trouvée dans Pennylane pour {frMonth(month, true)} ({check.requests}{" "}
            appels).
          </p>
        )}
        {check?.resumable && (
          <Alert>
            <ShieldAlert strokeWidth={1.8} />
            <AlertTitle>Publication interrompue</AlertTitle>
            <AlertDescription>
              Une écriture {type} a été créée dans Pennylane (n° {check.registry?.remoteId}) mais la
              vérification ou l’analytique est incomplète. Reprenez pour la compléter sans la recréer.
            </AlertDescription>
          </Alert>
        )}
        {check && !blocked && !check.verified && check.error && (
          <p role="alert" className="text-sm text-destructive">
            {check.error}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={checking || working} onClick={runCheck}>
            <RefreshCw className={checking ? "animate-spin" : undefined} strokeWidth={1.8} />
            Revérifier Pennylane
          </Button>
          {check?.resumable ? (
            <Button variant="secondary" disabled={working} onClick={() => setConfirm(true)}>
              Reprendre la publication
            </Button>
          ) : (
            <Button
              variant="secondary"
              disabled={working || checking || blocked || !canGenerate || dirty || !check?.verified}
              onClick={generate}
            >
              <FileJson2 strokeWidth={1.8} />
              Générer l’écriture {type}
            </Button>
          )}
          {dirty && (
            <span className="text-sm text-muted-foreground">
              Enregistrez le brouillon pour générer l’écriture.
            </span>
          )}
          {!dirty && !canGenerate && generateHint && (
            <span className="text-sm text-muted-foreground">{generateHint}</span>
          )}
        </div>
        {publishing && (
          <Progress value={publishing.percent} aria-label="Avancement de la publication">
            <ProgressLabel>{publishing.label}</ProgressLabel>
            <ProgressValue>
              {() => (publishing.percent === null ? "…" : `${publishing.percent} %`)}
            </ProgressValue>
          </Progress>
        )}
      </CardContent>

      <Dialog open={prepared !== null} onOpenChange={(open) => !open && !working && setPrepared(null)}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-auto sm:max-w-5xl">
          {prepared && (
            <>
              <DialogHeader>
                <DialogTitle>Écriture {type} à publier</DialogTitle>
                <DialogDescription>
                  Charge utile exacte envoyée à Pennylane pour la clôture du{" "}
                  {frDate(prepared.preview.closingDate)} (révision du brouillon {prepared.preview.revision}).
                </DialogDescription>
              </DialogHeader>
              <PreviewBody prepared={prepared} />
              {dryRun && (
                <Alert>
                  <ShieldAlert strokeWidth={1.8} />
                  <AlertTitle>Simulation enregistrée</AlertTitle>
                  <AlertDescription>{dryRun} Aucune écriture n’a été envoyée à Pennylane.</AlertDescription>
                </Alert>
              )}
              <DialogFooter>
                <Button variant="outline" disabled={working} onClick={() => setPrepared(null)}>
                  Fermer
                </Button>
                <Button
                  disabled={working || prepared.preview.payloadError !== null}
                  onClick={() => (writes ? setConfirm(true) : publish())}
                >
                  {working ? "En cours…" : writes ? "Publier dans Pennylane" : "Simuler la publication"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Publier l’écriture {type} dans Pennylane ?</AlertDialogTitle>
            <AlertDialogDescription>
              Cette action crée une écriture comptable dans Pennylane pour {frMonth(month, true)}. Elle ne
              peut pas être rejouée : une seconde publication du même mois est refusée.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuler</AlertDialogCancel>
            <AlertDialogAction onClick={publish}>Publier</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function BlockedAlert({ check }: { check: EntryCheck }) {
  return (
    <Alert variant="destructive" aria-live="polite">
      <ShieldAlert strokeWidth={1.8} />
      <AlertTitle>Génération et publication bloquées</AlertTitle>
      <AlertDescription>
        <ul className="list-disc space-y-1 pl-4">
          {check.messages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
        {check.existing.length > 0 && (
          <div className="mt-3 overflow-auto rounded-md border border-border bg-card text-foreground">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Écriture</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Libellé</TableHead>
                  <TableHead>Pièce</TableHead>
                  <TableHead className="text-right">Montant</TableHead>
                  <TableHead>Reconnue par</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {check.existing.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="figure">{entry.id}</TableCell>
                    <TableCell>{frDate(entry.date)}</TableCell>
                    <TableCell className="max-w-64 truncate" title={entry.label}>
                      {entry.label || "—"}
                    </TableCell>
                    <TableCell>{entry.pieceNumber || "—"}</TableCell>
                    <TableCell className="figure text-right">
                      {entry.amount ? frMoney(entry.amount) : "—"}
                    </TableCell>
                    <TableCell className="space-x-1">
                      {entry.matchedBy.map((m) => (
                        <Badge key={m} variant="secondary">
                          {MATCH_LABEL[m]}
                        </Badge>
                      ))}
                    </TableCell>
                    <TableCell>
                      {entry.url && (
                        <a
                          className="inline-flex items-center gap-1 text-brand-text underline-offset-4 hover:underline"
                          href={entry.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Ouvrir <ExternalLink className="size-3" strokeWidth={1.8} />
                        </a>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}

function PreviewBody({ prepared }: { prepared: Extract<EntryPreparation, { status: "ready" }> }) {
  const { preview, writesEnabled, guardReason } = prepared;
  const entry = preview.preview;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-2">
        <Badge variant="info">Journal {entry.journal_code}</Badge>
        <Badge variant="info">Date {frDate(entry.date)}</Badge>
        <Badge variant="info">Pièce {entry.piece_number}</Badge>
        <Badge variant="info">{entry.label}</Badge>
        <Badge variant={preview.balance.balanced ? "success" : "danger"}>
          Débit {frMoney(preview.balance.totalDebit)} · Crédit {frMoney(preview.balance.totalCredit)} ·{" "}
          {preview.balance.balanced ? "équilibrée" : `écart ${frMoney(preview.balance.difference)}`}
        </Badge>
        <Badge variant={writesEnabled ? "danger" : "warning"}>
          {writesEnabled ? "Écriture réelle activée" : "Simulation : rien n’est envoyé"}
        </Badge>
      </div>
      {!writesEnabled && guardReason && <p className="text-muted-foreground">{guardReason}</p>}
      {preview.payloadError && (
        <p role="alert" className="text-destructive">
          Charge utile à identifiants indisponible : {preview.payloadError}
        </p>
      )}
      {preview.warnings.length > 0 && (
        <ul className="list-disc pl-5 text-warning">
          {preview.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div className="max-h-72 overflow-auto rounded-md border border-border">
        <Table>
          <TableHeader className="sticky top-0 bg-card">
            <TableRow>
              <TableHead>Compte</TableHead>
              <TableHead>Libellé</TableHead>
              <TableHead className="text-right">Débit</TableHead>
              <TableHead className="text-right">Crédit</TableHead>
              <TableHead>Catégorie analytique</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entry.ledger_entry_lines.map((line, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: lignes d'aperçu sans identifiant, ordre fixe.
              <TableRow key={index}>
                <TableCell className="figure">{line.ledger_account_number}</TableCell>
                <TableCell className="max-w-96 truncate" title={line.label}>
                  {line.label}
                </TableCell>
                <TableCell className="figure text-right">
                  {Number(line.debit) ? frMoney(line.debit) : "—"}
                </TableCell>
                <TableCell className="figure text-right">
                  {Number(line.credit) ? frMoney(line.credit) : "—"}
                </TableCell>
                <TableCell>
                  {line.category ? `${line.category.family} / ${line.category.label}` : "—"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <details open={!writesEnabled}>
        <summary className="cursor-pointer text-muted-foreground">
          Charge utile JSON (
          {preview.payload ? "identifiants Pennylane résolus" : "numéros de compte, non résolue"})
        </summary>
        <pre className="figure mt-2 max-h-72 overflow-auto rounded-md bg-muted p-3 text-xs">
          {JSON.stringify(preview.payload ?? entry, null, 2)}
        </pre>
      </details>
    </div>
  );
}
