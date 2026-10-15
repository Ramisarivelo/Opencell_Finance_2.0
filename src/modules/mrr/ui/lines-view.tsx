"use client";

import { ArrowRight, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addMonths, type IsoMonth } from "@/lib/core/dates";
import { frMonth } from "@/lib/core/format";
import { cn } from "@/lib/utils";
import { type EditRequest, planEdit, previewImpact } from "../engine/edit";
import type { MrrLine, Scenario, VersionData } from "../engine/model";
import type { ScenarioComputation } from "../engine/scenario";
import { FREQUENCIES, FREQUENCY_LABELS } from "../engine/schema";
import { eur, int, LockedMark, ProjectText, shortMonth, signClass, signedEur } from "./format";

const field = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

/**
 * Lignes MRR (client × projet × produit) d'un scénario, par mois de l'exercice. Cliquer un mois de
 * prévision change le niveau de MRR de la ligne ; « Modifier » ouvre les attributs (nom du projet,
 * fréquence, TVA, début de facturation) ; l'identité d'une ligne portant des mois réels est verrouillée.
 */
export function LinesView({
  data,
  scenario,
  lines,
  computed,
  year,
  editable,
  busy,
  onAdd,
  onSave,
}: {
  data: VersionData;
  scenario: Scenario;
  lines: MrrLine[];
  computed: ScenarioComputation;
  year: number;
  editable: boolean;
  busy: boolean;
  onAdd: () => void;
  onSave: (request: EditRequest) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState<{ line: MrrLine; month: IsoMonth } | null>(null);
  const [attrs, setAttrs] = useState<MrrLine | null>(null);
  const months = computed.months.filter((m) => m.startsWith(`${year}-`));
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? lines.filter((l) =>
        `${l.client} ${l.projectCode} ${l.projectName ?? ""} ${l.product}`.toLowerCase().includes(needle),
      )
    : lines;

  return (
    <section className="glass p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">Lignes MRR {year}</h2>
          <p className="text-xs text-muted-foreground">
            Cliquez sur un mois de prévision pour changer le MRR de la ligne à partir de ce mois.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              aria-label="Rechercher une ligne"
              placeholder="Client, projet, produit…"
              className="w-64 pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Button variant="outline" onClick={onAdd} disabled={!editable || busy}>
            <Plus aria-hidden /> Ajouter une ligne
          </Button>
        </div>
      </div>
      <div className="max-h-[70vh] overflow-auto rounded-lg border">
        <Table className="min-w-[960px]">
          <TableHeader className="sticky top-0 z-10 bg-popover">
            <TableRow>
              <TableHead className="sticky left-0 z-20 min-w-64 bg-popover">
                Client / Projet / Produit
              </TableHead>
              {months.map((m) => (
                <TableHead key={m} className="text-right">
                  <span className="block">{shortMonth(m)}</span>
                  {m <= data.closingMonth && <LockedMark />}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((l) => (
              <TableRow key={l.id}>
                <TableCell className="sticky left-0 z-10 min-w-64 bg-popover/95">
                  <div className="truncate font-medium text-ink">{l.client}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    <ProjectText code={l.projectCode} name={l.projectName} /> · {l.product} ·{" "}
                    {FREQUENCY_LABELS[l.frequency]}
                  </div>
                  <button
                    type="button"
                    disabled={!editable || busy}
                    className="text-xs text-brand-text underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline"
                    onClick={() => setAttrs(l)}
                  >
                    Modifier la ligne
                  </button>
                </TableCell>
                {months.map((m) => {
                  const value = l.values[m] ?? "0";
                  const text = value === "0" ? "—" : int(value);
                  return (
                    <TableCell key={m} className="p-0 text-right">
                      {m <= data.closingMonth || !editable ? (
                        <span className="figure block px-2 py-2 text-muted-foreground">{text}</span>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setLevel({ line: l, month: m })}
                          title={`Modifier le MRR de ${frMonth(m)}`}
                          className="figure block w-full px-2 py-2 text-right transition-colors hover:bg-brand-tint focus-visible:bg-brand-tint focus-visible:outline-none"
                        >
                          {text}
                        </button>
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
            {shown.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={months.length + 1}
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {lines.length === 0
                    ? "Aucune ligne dans ce scénario."
                    : "Aucune ligne ne correspond à la recherche."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {level && (
        <LevelDialog
          data={data}
          scenario={scenario}
          lines={lines}
          computed={computed}
          target={level}
          busy={busy}
          onClose={() => setLevel(null)}
          onSave={onSave}
        />
      )}
      {attrs && (
        <AttributesDialog
          line={attrs}
          data={data}
          busy={busy}
          onClose={() => setAttrs(null)}
          onSave={onSave}
        />
      )}
    </section>
  );
}

function LevelDialog({
  data,
  scenario,
  lines,
  computed,
  target,
  busy,
  onClose,
  onSave,
}: {
  data: VersionData;
  scenario: Scenario;
  lines: MrrLine[];
  computed: ScenarioComputation;
  target: { line: MrrLine; month: IsoMonth };
  busy: boolean;
  onClose: () => void;
  onSave: (request: EditRequest) => Promise<boolean>;
}) {
  const current = target.line.values[target.month] ?? "0";
  const [amount, setAmount] = useState(current === "0" ? "" : current.replace(/\.00$/, ""));
  const [scope, setScope] = useState<"future" | "month" | "period">("future");
  const [endMonth, setEndMonth] = useState(data.horizon.end);
  const forecast: IsoMonth[] = [];
  for (let m = addMonths(data.closingMonth, 1); m <= data.horizon.end; m = addMonths(m, 1)) forecast.push(m);
  const request = useMemo<EditRequest>(
    () => ({
      kind: "level",
      lineId: target.line.id,
      month: target.month,
      value: amount.trim() === "" ? "0" : amount.trim(),
      scope,
      endMonth: scope === "period" ? endMonth : null,
    }),
    [target.line.id, target.month, amount, scope, endMonth],
  );
  const outcome = useMemo(() => {
    if (request.kind !== "level" || !/^\d+(\.\d{1,2})?$/.test(request.value))
      return { error: "Saisissez un montant positif (deux décimales au plus).", impact: null };
    try {
      const plan = planEdit(
        { lines, scenarioId: scenario.id, horizon: data.horizon, closingMonth: data.closingMonth },
        request,
      );
      return {
        error: "",
        impact: previewImpact(
          computed.monthly,
          lines,
          plan.afterLines,
          plan.changedLineIds,
          data.horizon,
          data.closingMonth,
        ),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "Saisie incomplète.", impact: null };
    }
  }, [request, lines, scenario.id, data.horizon, data.closingMonth, computed.monthly]);
  const first = outcome.impact?.yearEnds[0];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">
            MRR de {frMonth(target.month, true)}
          </DialogTitle>
          <DialogDescription>
            {target.line.client} ·{" "}
            <ProjectText code={target.line.projectCode} name={target.line.projectName} /> ·{" "}
            {target.line.product}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <label htmlFor="mrr-level-amount" className="text-sm font-medium text-ink">
            Nouveau MRR mensuel (0 pour arrêter la ligne)
          </label>
          <div className="relative">
            <Input
              id="mrr-level-amount"
              inputMode="decimal"
              className="figure pr-8 text-right"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(",", "."))}
              placeholder={int(current)}
            />
            <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
              €
            </span>
          </div>
          <span className="figure block text-xs font-normal text-muted-foreground">
            Actuellement {eur(current)}
          </span>
        </div>
        <label className="block space-y-1 text-sm font-medium text-ink">
          Durée de l'effet
          <select className={field} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
            <option value="future">À partir de ce mois, jusqu'à la fin de l'horizon</option>
            <option value="month">Ce mois uniquement</option>
            <option value="period">Sur une période</option>
          </select>
        </label>
        {scope === "period" && (
          <label className="block space-y-1 text-sm font-medium text-ink">
            Dernier mois concerné
            <select className={field} value={endMonth} onChange={(e) => setEndMonth(e.target.value)}>
              {forecast
                .filter((m) => m >= target.month)
                .map((m) => (
                  <option key={m} value={m}>
                    {frMonth(m, true)}
                  </option>
                ))}
            </select>
          </label>
        )}
        <div aria-live="polite" className="rounded-lg bg-muted/60 p-3 text-sm">
          {outcome.error ? (
            <p className="text-destructive">{outcome.error}</p>
          ) : first ? (
            <p className="figure flex flex-wrap items-center gap-1.5">
              <span className="font-sans text-muted-foreground">MRR fin {first.year} :</span>{" "}
              {eur(first.before)}
              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
              <span className="font-medium">{eur(first.after)}</span>
              <span className={cn("text-xs", signClass(first.after.minus(first.before)))}>
                ({signedEur(first.after.minus(first.before))})
              </span>
            </p>
          ) : (
            <p className="text-muted-foreground">Aucun effet sur le MRR de fin d'exercice.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button
            disabled={busy || outcome.error !== ""}
            onClick={async () => {
              if (await onSave(request)) onClose();
            }}
          >
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AttributesDialog({
  line,
  data,
  busy,
  onClose,
  onSave,
}: {
  line: MrrLine;
  data: VersionData;
  busy: boolean;
  onClose: () => void;
  onSave: (request: EditRequest) => Promise<boolean>;
}) {
  const hasActuals = Object.keys(line.values).some((m) => m <= data.closingMonth);
  const [draft, setDraft] = useState({
    client: line.client,
    projectCode: line.projectCode,
    projectName: line.projectName ?? "",
    product: line.product,
    frequency: line.frequency,
    vatPercent: line.vatPercent,
    startDate: line.startDate ?? "",
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-heading text-lg font-semibold text-ink">Modifier la ligne</DialogTitle>
          <DialogDescription>
            {hasActuals
              ? "Cette ligne porte des mois réels : client, code projet et produit sont verrouillés. Le nom du projet, la fréquence, la TVA et la date de début restent modifiables."
              : "Les modifications sont tracées dans le journal."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {(
            [
              ["client", "Client", true],
              ["projectCode", "Code projet (Long code)", true],
              ["projectName", "Nom du projet", false],
              ["product", "Produit", true],
            ] as const
          ).map(([key, label, identity]) => (
            <div key={key} className="space-y-1">
              <label htmlFor={`mrr-attr-${key}`} className="text-xs font-medium text-ink-2">
                {label}
              </label>
              <Input
                id={`mrr-attr-${key}`}
                value={draft[key]}
                disabled={identity && hasActuals}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </div>
          ))}
          <label className="space-y-1 text-xs font-medium text-ink-2">
            Fréquence de facturation
            <select
              className={field}
              value={draft.frequency}
              onChange={(e) => setDraft({ ...draft, frequency: e.target.value as typeof draft.frequency })}
            >
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABELS[f]}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-2">
            TVA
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
              <option value="">À compléter</option>
              <option value="0">0 %</option>
              <option value="20">20 %</option>
            </select>
          </label>
          <div className="col-span-2 space-y-1">
            <label htmlFor="mrr-attr-start" className="text-xs font-medium text-ink-2">
              Date de début de facturation (facultative)
            </label>
            <Input
              id="mrr-attr-start"
              type="date"
              value={draft.startDate}
              onChange={(e) => setDraft({ ...draft, startDate: e.target.value })}
            />
          </div>
        </div>
        <DialogFooter className="sm:justify-between">
          {!hasActuals ? (
            confirmDelete ? (
              <Button
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  if (await onSave({ kind: "delete-line", lineId: line.id })) onClose();
                }}
              >
                Confirmer la suppression de la ligne
              </Button>
            ) : (
              <Button variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>
                Supprimer la ligne
              </Button>
            )
          ) : (
            <span />
          )}
          <span className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Annuler
            </Button>
            <Button
              disabled={busy || !draft.client.trim() || !draft.projectCode.trim() || !draft.product.trim()}
              onClick={async () => {
                const ok = await onSave({
                  kind: "attributes",
                  lineId: line.id,
                  update: {
                    client: draft.client,
                    projectCode: draft.projectCode,
                    projectName: draft.projectName.trim() || null,
                    product: draft.product,
                    frequency: draft.frequency,
                    vatPercent: draft.vatPercent,
                    startDate: draft.startDate || null,
                  },
                });
                if (ok) onClose();
              }}
            >
              Enregistrer
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
