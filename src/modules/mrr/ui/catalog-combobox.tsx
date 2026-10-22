"use client";

import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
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
import { norm } from "@/lib/core/text";
import { cn } from "@/lib/utils";

export type CatalogOption = {
  value: string;
  /** Texte affiché (par défaut la valeur). */
  label?: ReactNode;
  /** Texte de recherche supplémentaire (nom du projet…). */
  search?: string;
  /** Précision affichée en gris à droite. */
  hint?: string;
};

/**
 * Liste déroulante avec recherche sur un catalogue (clients, projets, sous-catégories de revenu).
 * L'utilisateur choisit une valeur existante ; une valeur absente du catalogue n'est possible que par un
 * choix explicite « Utiliser … », signalé ensuite comme hors catalogue.
 */
export function CatalogCombobox({
  id,
  value,
  options,
  onChange,
  placeholder,
  disabled,
  allowCustom = true,
  loading = false,
}: {
  id?: string;
  value: string;
  options: CatalogOption[];
  onChange: (value: string, option: CatalogOption | null) => void;
  placeholder: string;
  disabled?: boolean;
  allowCustom?: boolean;
  loading?: boolean;
}) {
  const t = useTranslations("mrr.catalog");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = options.find((option) => norm(option.value) === norm(value));
  const typed = query.trim();
  const canCustom =
    allowCustom && typed !== "" && !options.some((option) => norm(option.value) === norm(typed));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            className="h-9 w-full justify-between px-3 text-left font-normal"
          />
        }
      >
        <span className={cn("min-w-0 flex-1 truncate", !value && "text-muted-foreground")}>
          {value ? (selected?.label ?? value) : placeholder}
        </span>
        {value && !selected && !loading && (
          <span className="shrink-0 rounded bg-warning-tint px-1.5 text-[10.5px] font-medium text-warning">
            {t("outside")}
          </span>
        )}
        <ChevronsUpDown className="ml-2 size-4 shrink-0 opacity-60" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(420px,92vw)] gap-0 p-0">
        <Command>
          <CommandInput placeholder={t("search")} value={query} onValueChange={setQuery} />
          <CommandList className="max-h-[300px]">
            <CommandEmpty>{loading ? t("loading") : t("empty")}</CommandEmpty>
            {canCustom && (
              <CommandGroup heading={t("newGroup")}>
                <CommandItem
                  value={`__custom ${typed}`}
                  onSelect={() => {
                    onChange(typed, null);
                    setOpen(false);
                  }}
                >
                  <Plus className="size-4 text-brand-text" aria-hidden />
                  <span className="min-w-0 truncate">{t("use", { value: typed })}</span>
                </CommandItem>
              </CommandGroup>
            )}
            {options.length > 0 && (
              <CommandGroup heading={t("knownGroup")}>
                {options.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={`${option.value} ${option.search ?? ""}`}
                    onSelect={() => {
                      onChange(option.value, option);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn("size-4 shrink-0", selected === option ? "opacity-100" : "opacity-0")}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">{option.label ?? option.value}</span>
                    {option.hint && (
                      <span className="shrink-0 text-xs text-muted-foreground">{option.hint}</span>
                    )}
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
