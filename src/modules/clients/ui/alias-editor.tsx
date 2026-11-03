"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addAliasAction, removeAliasAction } from "../actions";
import type { Alias, ClientsState, Role } from "../core/types";
import { useActionRunner } from "./shared";

/**
 * Autres orthographes d'une fiche (client final ou client facturé) : elles sont reconnues comme ce client
 * dans Fact_Revenue, les versions MRR et Pennylane. La source de chaque alias s'affiche en infobulle.
 */
export function AliasEditor({
  party,
  ownerId,
  aliases,
  canEdit,
  onChanged,
}: {
  party: Role;
  ownerId: string;
  aliases: Alias[];
  canEdit: boolean;
  /** Reçoit l'état d'ensemble renvoyé par l'action (compteurs, rapprochements). */
  onChanged: (state: ClientsState) => void | Promise<void>;
}) {
  const t = useTranslations("clients");
  const run = useActionRunner();
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    const name = alias.trim();
    if (name === "") return;
    setBusy(true);
    const result = await run(() => addAliasAction(party, ownerId, name));
    setBusy(false);
    if (!result.ok) return;
    setAlias("");
    await onChanged(result.data);
  }

  async function remove(id: string) {
    setBusy(true);
    const result = await run(() => removeAliasAction(party, id));
    setBusy(false);
    if (result.ok) await onChanged(result.data);
  }

  return (
    <section className="space-y-2">
      <h3 className="font-heading text-sm font-semibold text-ink">{t("aliases.title")}</h3>
      <p className="text-xs text-muted-foreground">{t(`aliases.help_${party}`)}</p>
      <div className="flex flex-wrap gap-1.5">
        {aliases.length === 0 && <span className="text-xs text-muted-foreground">{t("aliases.empty")}</span>}
        {aliases.map((item) => (
          <Badge
            key={item.id}
            variant="secondary"
            title={t("aliases.source", { source: t(`aliasSources.${item.source}`) })}
          >
            {item.alias}
            {canEdit && (
              <button
                type="button"
                className="ml-1 rounded-sm hover:text-destructive"
                aria-label={t("aliases.remove", { alias: item.alias })}
                disabled={busy}
                onClick={() => void remove(item.id)}
              >
                <X aria-hidden />
              </button>
            )}
          </Badge>
        ))}
      </div>
      {canEdit && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <Input
            value={alias}
            disabled={busy}
            placeholder={t("aliases.placeholder")}
            aria-label={t("aliases.placeholder")}
            onChange={(event) => setAlias(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={busy || alias.trim() === ""}>
            {t("aliases.add")}
          </Button>
        </form>
      )}
    </section>
  );
}
