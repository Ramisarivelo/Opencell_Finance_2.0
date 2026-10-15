"use client";

import { Check, ChevronsUpDown, PackagePlus, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { MrrLine } from "../engine/model";
import { FREQUENCY_LABELS } from "../engine/schema";
import type { CatalogItem } from "../server/actions";
import { eur, ProjectText } from "./format";

/**
 * Sélecteur de ligne MRR (client × projet × produit) avec recherche : lignes du scénario
 * (avec leur MRR du mois précédent et la raison d'une éventuelle indisponibilité), identités
 * connues de Fact_Revenue pas encore dans le scénario, et création manuelle.
 */

export type PickerValue =
  | { kind: "line"; lineId: string }
  | { kind: "new"; catalogKey: string | null }
  | null;

export type PickerOption = {
  line: MrrLine;
  previousMrr: string;
  /** Raison pour laquelle cette ligne ne convient pas au type de mouvement choisi. */
  disabledReason: string | null;
};

export const catalogKeyOf = (item: Pick<CatalogItem, "client" | "projectCode" | "product">) =>
  [item.client, item.projectCode, item.product].join("\u0000").toLowerCase();

export function LinePicker({
  options,
  catalog,
  catalogLoading,
  value,
  onChange,
  disabled,
  id,
}: {
  options: PickerOption[];
  catalog: CatalogItem[] | null;
  catalogLoading: boolean;
  value: PickerValue;
  onChange: (value: PickerValue) => void;
  disabled?: boolean;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const known = useMemo(() => new Set(options.map((o) => catalogKeyOf(o.line))), [options]);
  const extra = useMemo(
    () => (catalog ?? []).filter((item) => !known.has(catalogKeyOf(item))),
    [catalog, known],
  );
  const selected = value?.kind === "line" ? options.find((o) => o.line.id === value.lineId) : undefined;
  const picked = value?.kind === "new" ? extra.find((i) => catalogKeyOf(i) === value.catalogKey) : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            className="h-auto min-h-10 w-full justify-between py-1.5 text-left font-normal"
          />
        }
      >
        <span className="min-w-0 flex-1">
          {selected ? (
            <span className="block min-w-0">
              <span className="block truncate font-medium text-ink">{selected.line.client}</span>
              <span className="block truncate text-xs text-muted-foreground">
                <ProjectText code={selected.line.projectCode} name={selected.line.projectName} /> ·{" "}
                {selected.line.product}
              </span>
            </span>
          ) : value?.kind === "new" ? (
            <span className="block min-w-0">
              <span className="block truncate font-medium text-ink">
                {picked ? picked.client : "Nouvelle ligne manuelle"}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {picked ? (
                  <>
                    <ProjectText code={picked.projectCode} name={picked.projectName} /> · {picked.product}
                  </>
                ) : (
                  "À décrire ci-dessous"
                )}
              </span>
            </span>
          ) : (
            <span className="text-muted-foreground">Choisir un client, un projet et un produit…</span>
          )}
        </span>
        <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-60" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(560px,92vw)] gap-0 p-0">
        <Command>
          <CommandInput placeholder="Rechercher un client, un code projet, un produit…" />
          <CommandList className="max-h-[320px]">
            <CommandEmpty>Aucune ligne trouvée. Créez-la manuellement ci-dessous.</CommandEmpty>
            <CommandGroup heading="Nouvelle ligne">
              <CommandItem
                value="__nouvelle_ligne_manuelle"
                onSelect={() => {
                  onChange({ kind: "new", catalogKey: null });
                  setOpen(false);
                }}
              >
                <Plus className="size-4 text-brand-text" aria-hidden />
                <span className="font-medium">Créer une ligne manuellement</span>
              </CommandItem>
            </CommandGroup>
            {options.length > 0 && (
              <CommandGroup heading="Lignes du scénario">
                {options.map((option) => (
                  <CommandItem
                    key={option.line.id}
                    value={`${option.line.client} ${option.line.projectCode} ${option.line.projectName ?? ""} ${option.line.product} ${option.line.id}`}
                    disabled={option.disabledReason !== null}
                    onSelect={() => {
                      onChange({ kind: "line", lineId: option.line.id });
                      setOpen(false);
                    }}
                    className="items-start"
                  >
                    <Check
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        selected?.line.id === option.line.id ? "opacity-100" : "opacity-0",
                      )}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{option.line.client}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        <ProjectText code={option.line.projectCode} name={option.line.projectName} /> ·{" "}
                        {option.line.product} · {FREQUENCY_LABELS[option.line.frequency]}
                      </span>
                      {option.disabledReason && (
                        <span className="block text-xs text-warning">{option.disabledReason}</span>
                      )}
                    </span>
                    <span className="figure shrink-0 text-xs text-muted-foreground">
                      {eur(option.previousMrr)}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {(extra.length > 0 || catalogLoading) && (
              <CommandGroup heading="Connus de Fact_Revenue (pas encore dans ce scénario)">
                {catalogLoading && extra.length === 0 && (
                  <div className="px-2 py-2 text-xs text-muted-foreground">Chargement des factures…</div>
                )}
                {extra.map((item) => (
                  <CommandItem
                    key={catalogKeyOf(item)}
                    value={`${item.client} ${item.projectCode} ${item.projectName ?? ""} ${item.product} fact`}
                    onSelect={() => {
                      onChange({ kind: "new", catalogKey: catalogKeyOf(item) });
                      setOpen(false);
                    }}
                    className="items-start"
                  >
                    <PackagePlus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{item.client}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        <ProjectText code={item.projectCode} name={item.projectName} /> · {item.product}
                      </span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
