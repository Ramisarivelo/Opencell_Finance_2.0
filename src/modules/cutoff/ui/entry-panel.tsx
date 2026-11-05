"use client";
import { CircleCheck, ExternalLink, FileJson2, RefreshCw, ShieldAlert } from "lucide-react";
import { useTranslations } from "next-intl";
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
import { useFormat } from "@/i18n/use-format";
import { checkEntryAction, type EntryPreparation, prepareEntryAction, publishEntryAction } from "../actions";
import type { EntryCheck } from "../entry";
import { localizeMessage } from "./localize";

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
  secondary = false,
}: {
  type: "PCA" | "FAE";
  month: string;
  dirty: boolean;
  /** Étape secondaire : la génération Power BI est l'action principale de la clôture. */
  secondary?: boolean;
  /** Le brouillon produit une écriture équilibrée sans contrôle bloquant. */
  canGenerate: boolean;
  generateHint: string | null;
}) {
  const t = useTranslations("cutoff");
  const f = useFormat();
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
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setChecking(false);
    }
  }, [type, month, t]);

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
        toast.error(t("entry.blockedToast"));
      } else {
        setCheck(result.check);
        setPrepared(result);
      }
    } catch (e) {
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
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
          toast.error(t("entry.publishBlockedToast"));
          return;
        }
        if (outcome.status === "dry_run") {
          setDryRun(localizeMessage(t, outcome.reason));
          toast.success(t("entry.dryRunToast"));
          return;
        }
        const p = outcome.progress;
        setPublishing({
          label: t("entry.publishingLabel", { type }),
          percent: p.total > 0 ? Math.round((p.processed / p.total) * 100) : null,
        });
        if (outcome.status !== "in_progress") {
          toast.success(t("entry.publishedToast", { type, id: outcome.remoteId ?? "?" }));
          setPrepared(null);
          setPublishing(null);
          await runCheck();
          return;
        }
      }
    } catch (e) {
      setError(localizeMessage(t, e instanceof Error ? e.message : String(e)));
    } finally {
      setWorking(false);
    }
  }

  const blocked = check?.blocked ?? false;
  const writes = prepared?.writesEnabled ?? false;
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t("entry.title", { type })}</CardTitle>
        <CardDescription>
          {t("entry.description", {
            month: f.month(month, true),
            accounts: type === "PCA" ? "4871" : "4181 / 44587",
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {secondary && <p className="text-sm text-muted-foreground">{t("entry.secondaryHint")}</p>}
        {checking && !check && <p className="text-sm text-muted-foreground">{t("entry.checking")}</p>}
        {check && blocked && <BlockedAlert check={check} />}
        {check && !blocked && check.verified && check.existing.length === 0 && !check.resumable && (
          <p className="flex items-center gap-2 text-sm text-success">
            <CircleCheck className="size-4" strokeWidth={1.8} />
            {t("entry.noneFound", { type, month: f.month(month, true), requests: check.requests })}
          </p>
        )}
        {check?.resumable && (
          <Alert>
            <ShieldAlert strokeWidth={1.8} />
            <AlertTitle>{t("entry.interruptedTitle")}</AlertTitle>
            <AlertDescription>
              {t("entry.interruptedBody", { type, id: check.registry?.remoteId ?? "?" })}
            </AlertDescription>
          </Alert>
        )}
        {check && !blocked && !check.verified && check.error && (
          <p role="alert" className="text-sm text-destructive">
            {localizeMessage(t, check.error)}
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
            {t("entry.recheck")}
          </Button>
          {check?.resumable ? (
            <Button variant="secondary" disabled={working} onClick={() => setConfirm(true)}>
              {t("entry.resume")}
            </Button>
          ) : (
            <Button
              variant={secondary ? "outline" : "secondary"}
              disabled={working || checking || blocked || !canGenerate || dirty || !check?.verified}
              onClick={generate}
            >
              <FileJson2 strokeWidth={1.8} />
              {t("entry.generate", { type })}
            </Button>
          )}
          {dirty && <span className="text-sm text-muted-foreground">{t("entry.saveToGenerate")}</span>}
          {!dirty && !canGenerate && generateHint && (
            <span className="text-sm text-muted-foreground">{generateHint}</span>
          )}
        </div>
        {publishing && (
          <Progress value={publishing.percent} aria-label={t("entry.publishingAria")}>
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
                <DialogTitle>{t("entry.dialog.title", { type })}</DialogTitle>
                <DialogDescription>
                  {t("entry.dialog.description", {
                    date: f.date(prepared.preview.closingDate),
                    revision: prepared.preview.revision,
                  })}
                </DialogDescription>
              </DialogHeader>
              <PreviewBody prepared={prepared} />
              {dryRun && (
                <Alert>
                  <ShieldAlert strokeWidth={1.8} />
                  <AlertTitle>{t("entry.dialog.dryRunTitle")}</AlertTitle>
                  <AlertDescription>{t("entry.dialog.dryRunBody", { reason: dryRun })}</AlertDescription>
                </Alert>
              )}
              <DialogFooter>
                <Button variant="outline" disabled={working} onClick={() => setPrepared(null)}>
                  {t("entry.dialog.close")}
                </Button>
                <Button
                  disabled={working || prepared.preview.payloadError !== null}
                  onClick={() => (writes ? setConfirm(true) : publish())}
                >
                  {working
                    ? t("entry.dialog.working")
                    : writes
                      ? t("entry.dialog.publish")
                      : t("entry.dialog.simulate")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("entry.confirm.title", { type })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("entry.confirm.body", { month: f.month(month, true) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("entry.confirm.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={publish}>{t("entry.confirm.action")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function BlockedAlert({ check }: { check: EntryCheck }) {
  const t = useTranslations("cutoff");
  const f = useFormat();
  // Motifs codés traduits ; le message d'erreur Pennylane (s'il y en a un) est localisé par motif connu.
  const messages = [
    ...check.blockers.map((b) => t(`entry.blockers.${b.code}`, b.params)),
    ...(check.error ? [localizeMessage(t, check.error)] : []),
  ];
  return (
    <Alert variant="destructive" aria-live="polite">
      <ShieldAlert strokeWidth={1.8} />
      <AlertTitle>{t("entry.blockedTitle")}</AlertTitle>
      <AlertDescription>
        <ul className="list-disc space-y-1 pl-4">
          {messages.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
        {check.existing.length > 0 && (
          <div className="mt-3 overflow-hidden rounded-lg border border-border text-foreground">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("entry.table.entry")}</TableHead>
                  <TableHead>{t("entry.table.date")}</TableHead>
                  <TableHead>{t("entry.table.label")}</TableHead>
                  <TableHead>{t("entry.table.piece")}</TableHead>
                  <TableHead className="text-right">{t("entry.table.amount")}</TableHead>
                  <TableHead>{t("entry.table.matchedBy")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {check.existing.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="figure">{entry.id}</TableCell>
                    <TableCell>{f.date(entry.date)}</TableCell>
                    <TableCell className="max-w-64 truncate" title={entry.label}>
                      {entry.label || "—"}
                    </TableCell>
                    <TableCell>{entry.pieceNumber || "—"}</TableCell>
                    <TableCell className="figure text-right">
                      {entry.amount ? f.money(entry.amount) : "—"}
                    </TableCell>
                    <TableCell className="space-x-1">
                      {entry.matchedBy.map((m) => (
                        <Badge key={m} variant="secondary">
                          {t(`entry.match.${m}`)}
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
                          {t("entry.table.open")} <ExternalLink className="size-3" strokeWidth={1.8} />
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
  const t = useTranslations("cutoff");
  const f = useFormat();
  const { preview, writesEnabled, guardReason } = prepared;
  const entry = preview.preview;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap gap-2">
        <Badge variant="info">{t("entry.preview.journal", { code: entry.journal_code })}</Badge>
        <Badge variant="info">{t("entry.preview.date", { date: f.date(entry.date) })}</Badge>
        <Badge variant="info">{t("entry.preview.piece", { piece: entry.piece_number })}</Badge>
        <Badge variant="info">{entry.label}</Badge>
        <Badge variant={preview.balance.balanced ? "success" : "danger"}>
          {t("entry.preview.balance", {
            debit: f.money(preview.balance.totalDebit),
            credit: f.money(preview.balance.totalCredit),
            state: preview.balance.balanced
              ? t("entry.preview.balanced")
              : t("entry.preview.gap", { difference: f.money(preview.balance.difference) }),
          })}
        </Badge>
        <Badge variant={writesEnabled ? "danger" : "warning"}>
          {writesEnabled ? t("entry.preview.writes") : t("entry.preview.simulation")}
        </Badge>
      </div>
      {!writesEnabled && guardReason && (
        <p className="text-muted-foreground">{localizeMessage(t, guardReason)}</p>
      )}
      {preview.payloadError && (
        <p role="alert" className="text-destructive">
          {t("entry.preview.payloadError", { error: localizeMessage(t, preview.payloadError) })}
        </p>
      )}
      {preview.warnings.length > 0 && (
        <ul className="list-disc pl-5 text-warning">
          {preview.warnings.map((w) => (
            <li key={w}>{localizeMessage(t, w)}</li>
          ))}
        </ul>
      )}
      <div className="overflow-hidden rounded-lg border border-border">
        <Table maxHeight="18rem">
          <TableHeader>
            <TableRow>
              <TableHead>{t("entry.preview.account")}</TableHead>
              <TableHead>{t("entry.preview.label")}</TableHead>
              <TableHead className="text-right">{t("entry.preview.debit")}</TableHead>
              <TableHead className="text-right">{t("entry.preview.credit")}</TableHead>
              <TableHead>{t("entry.preview.category")}</TableHead>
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
                  {Number(line.debit) ? f.money(line.debit) : "—"}
                </TableCell>
                <TableCell className="figure text-right">
                  {Number(line.credit) ? f.money(line.credit) : "—"}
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
          {t("entry.preview.payload", {
            state: preview.payload
              ? t("entry.preview.payloadResolved")
              : t("entry.preview.payloadUnresolved"),
          })}
        </summary>
        <pre className="figure mt-2 max-h-72 overflow-auto rounded-md bg-muted p-3 text-xs">
          {JSON.stringify(preview.payload ?? entry, null, 2)}
        </pre>
      </details>
    </div>
  );
}
