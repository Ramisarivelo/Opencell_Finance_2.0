"use client";

import { Copy, DatabaseZap, FilePlus2, FileSpreadsheet, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { addMonths } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import { cn } from "@/lib/utils";
import { VERSION_STATUS_LABELS } from "../engine/model";
import type { CreateInput } from "../server/actions";
import type { VersionListItem } from "../server/repository";
import { type ImportedMrr, parseMrrWorkbook } from "../workbook";

type Mode = CreateInput["mode"];

const MODES: { value: Mode; title: string; hint: string; icon: typeof FilePlus2 }[] = [
  { value: "empty", title: "MRR vide", hint: "Vous saisissez les lignes une à une.", icon: FilePlus2 },
  {
    value: "facts",
    title: "Depuis Fact_Revenue",
    hint: "Les mois réels viennent des factures ; la prévision est prolongée à plat.",
    icon: DatabaseZap,
  },
  {
    value: "import",
    title: "Importer un classeur Excel",
    hint: "Même format que le fichier déposé dans la Base de facturation.",
    icon: FileSpreadsheet,
  },
  {
    value: "duplicate",
    title: "Dupliquer une version",
    hint: "Nouveau brouillon copié d'une version existante.",
    icon: Copy,
  },
];

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

export function CreateDialog({
  open,
  onOpenChange,
  versions,
  factsAvailable,
  initialMode = "empty",
  initialSource,
  busy,
  onCreate,
  onOpenVersion,
  onDeleteDraft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versions: VersionListItem[];
  factsAvailable: boolean;
  initialMode?: Mode;
  initialSource?: string | null;
  busy: boolean;
  onCreate: (input: CreateInput) => Promise<boolean>;
  onOpenVersion: (id: string) => void;
  onDeleteDraft: (id: string) => Promise<boolean>;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [closing, setClosing] = useState(addMonths(new Date().toISOString().slice(0, 7), -1));
  const [label, setLabel] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ImportedMrr | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState("");
  const [align, setAlign] = useState(true);
  const [confirmDraft, setConfirmDraft] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: réinitialisation à l'ouverture seulement.
  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setLabel("");
    setFile(null);
    setParsed(null);
    setParseError("");
    setConfirmDraft(null);
    setSourceId(initialSource ?? versions[0]?.id ?? "");
    const source = versions.find((v) => v.id === initialSource);
    if (source) setClosing(source.closingMonth);
  }, [open, initialMode, initialSource]);

  async function pick(next: File | null) {
    setFile(next);
    setParsed(null);
    setParseError("");
    if (!next) return;
    setParsing(true);
    try {
      const result = await parseMrrWorkbook(next, next.name);
      setParsed(result);
      if (result.closingMonth) setClosing(result.closingMonth);
    } catch (e) {
      setParseError(e instanceof Error ? e.message : "Classeur illisible.");
    } finally {
      setParsing(false);
    }
  }

  const source = versions.find((v) => v.id === sourceId);
  const effectiveClosing = mode === "duplicate" && source ? source.closingMonth : closing;
  const sameMonth = useMemo(
    () => versions.filter((v) => v.closingMonth === effectiveClosing && v.status !== "ARCHIVED"),
    [versions, effectiveClosing],
  );
  const drafts = sameMonth.filter((v) => v.status === "DRAFT");
  const nextNumber =
    mode === "duplicate" && source
      ? Math.max(...versions.filter((v) => v.mrrId === source.mrrId).map((v) => v.number)) + 1
      : Math.max(0, ...versions.filter((v) => v.mrrId === sameMonth[0]?.mrrId).map((v) => v.number)) + 1;
  const ready =
    mode === "empty" ||
    (mode === "facts" && factsAvailable) ||
    (mode === "import" && parsed !== null && /^\d{4}-\d{2}$/.test(closing)) ||
    (mode === "duplicate" && source !== undefined);

  async function submit() {
    const ok = await onCreate({
      mode,
      closingMonth: effectiveClosing,
      label: label.trim() || undefined,
      imported: mode === "import" ? parsed?.content : undefined,
      alignWithFacts: mode === "import" ? align && factsAvailable : undefined,
      sourceVersionId: mode === "duplicate" ? sourceId : undefined,
    });
    if (ok) onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] gap-4 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">Nouveau MRR</DialogTitle>
          <DialogDescription>
            Choisissez comment démarrer. Chaque création ajoute une version v1, v2… pour le mois de clôture :
            rien n'est écrasé.
          </DialogDescription>
        </DialogHeader>

        <div role="radiogroup" aria-label="Point de départ" className="grid gap-2 sm:grid-cols-2">
          {MODES.map((m) => {
            const disabled =
              (m.value === "facts" && !factsAvailable) || (m.value === "duplicate" && versions.length === 0);
            return (
              // biome-ignore lint/a11y/useSemanticElements: cartes de choix, boutons radio stylés.
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={mode === m.value}
                disabled={disabled}
                onClick={() => setMode(m.value)}
                className={cn(
                  "flex items-start gap-3 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
                  mode === m.value ? "border-brand bg-brand-tint/50" : "hover:bg-muted/60",
                )}
              >
                <m.icon className="mt-0.5 size-5 shrink-0 text-brand-text" aria-hidden strokeWidth={1.8} />
                <span className="min-w-0">
                  <span className="block font-medium text-ink">{m.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {disabled && m.value === "facts"
                      ? "Actualisez d'abord Fact_Revenue dans Sources de données."
                      : m.hint}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {mode === "import" && (
          <div className="space-y-2 rounded-lg border bg-card/60 p-3">
            <label htmlFor={`${id}-file`} className="text-sm font-medium text-ink">
              Classeur (.xlsx)
            </label>
            <Input
              id={`${id}-file`}
              type="file"
              accept=".xlsx,.xlsm"
              onChange={(e) => pick(e.target.files?.[0] ?? null)}
            />
            <p className="text-xs text-muted-foreground">
              Formats reconnus : « MRR final » (Summary, Board - Forecast, Sales - Funnel), v6 à trois
              scénarios et v2 historique. Le fichier est lu dans votre navigateur.
            </p>
            {parsing && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Lecture du classeur…
              </p>
            )}
            {parseError && (
              <p
                role="alert"
                className="whitespace-pre-line rounded-md bg-danger-tint p-2 text-sm text-destructive"
              >
                {parseError}
              </p>
            )}
            {parsed && (
              <div className="space-y-1.5 rounded-md bg-success-tint p-2.5 text-sm text-ink">
                <p className="font-medium text-success">
                  {file?.name} · format {parsed.format === "v2" ? "v2 historique" : "MRR final / v6"}
                </p>
                <ul className="text-xs text-ink-2">
                  {parsed.scenarios.map((s) => (
                    <li key={s.code}>
                      <span className="figure">{s.code}</span> · {s.label} : {s.lines} ligne
                      {s.lines > 1 ? "s" : ""}
                    </li>
                  ))}
                  <li>{parsed.psRows} ligne(s) de Professional Services</li>
                  <li>
                    Clôture {parsed.closingMonth ? frMonth(parsed.closingMonth, true) : "non détectée"}
                    {parsed.closingSource ? ` (source : ${parsed.closingSource})` : ""} · horizon{" "}
                    {frMonth(parsed.content.horizon.start)} – {frMonth(parsed.content.horizon.end)}
                  </li>
                </ul>
                {parsed.warnings.slice(0, 2).map((w) => (
                  <p key={w} className="text-xs text-warning">
                    {w.length > 220 ? `${w.slice(0, 220)}…` : w}
                  </p>
                ))}
              </div>
            )}
            {factsAvailable && (
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 accent-[var(--brand)]"
                  checked={align}
                  onChange={(e) => setAlign(e.target.checked)}
                />
                <span>
                  Aligner les mois réels sur Fact_Revenue
                  <span className="block text-xs text-muted-foreground">
                    Les mois jusqu'à la clôture prennent le montant facturé ; la prévision du classeur est
                    conservée.
                  </span>
                </span>
              </label>
            )}
          </div>
        )}

        {mode === "duplicate" && (
          <label className="block space-y-1 text-sm font-medium text-ink">
            Version à dupliquer
            <select className={field} value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {frMonth(v.closingMonth)} · v{v.number}
                  {v.label ? ` « ${v.label} »` : ""} · {VERSION_STATUS_LABELS[v.status]}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          {mode !== "duplicate" && (
            <div className="space-y-1">
              <label htmlFor={`${id}-closing`} className="text-sm font-medium text-ink">
                Mois de clôture
              </label>
              <Input
                id={`${id}-closing`}
                type="month"
                value={closing}
                onChange={(e) => setClosing(e.target.value)}
              />
              <span className="block text-xs font-normal text-muted-foreground">
                Les mois jusqu'à cette date sont réels, les suivants prévisionnels. Modifiable plus tard.
              </span>
            </div>
          )}
          <div className={cn("space-y-1", mode === "duplicate" && "sm:col-span-2")}>
            <label htmlFor={`${id}-label`} className="text-sm font-medium text-ink">
              Nom de la version (facultatif)
            </label>
            <Input
              id={`${id}-label`}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Hypothèses prudentes…"
              maxLength={120}
            />
          </div>
        </div>

        {mode !== "duplicate" && sameMonth.length > 0 && (
          <div
            className={cn(
              "space-y-2 rounded-lg border p-3 text-sm",
              drafts.length ? "border-warning/40 bg-warning-tint/60" : "bg-muted/50",
            )}
          >
            <p className="flex items-start gap-2 font-medium text-ink">
              {drafts.length > 0 && (
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              )}
              <span>
                {sameMonth.length === 1
                  ? "Une version existe déjà"
                  : `${sameMonth.length} versions existent déjà`}{" "}
                pour {frMonth(effectiveClosing, true)}.
              </span>
            </p>
            <ul className="space-y-1.5">
              {sameMonth.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-2">
                  <span className="figure font-medium">v{v.number}</span>
                  {v.label && <span className="text-ink-2">« {v.label} »</span>}
                  <Badge variant={v.status === "VALIDATED" ? "success" : "warning"}>
                    {VERSION_STATUS_LABELS[v.status]}
                  </Badge>
                  {v.status === "DRAFT" && (
                    <span className="ml-auto flex flex-wrap gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onOpenVersion(v.id);
                          onOpenChange(false);
                        }}
                      >
                        Reprendre le brouillon
                      </Button>
                      {confirmDraft === v.id ? (
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          onClick={async () => {
                            await onDeleteDraft(v.id);
                            setConfirmDraft(null);
                          }}
                        >
                          Confirmer la suppression
                        </Button>
                      ) : (
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDraft(v.id)}>
                          Supprimer le brouillon
                        </Button>
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Vous pouvez aussi créer la version v{nextNumber} à côté : les versions existantes restent
              intactes.
            </p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Annuler
          </Button>
          <Button onClick={submit} disabled={busy || !ready}>
            {busy ? "Création…" : `Créer la version v${nextNumber}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
