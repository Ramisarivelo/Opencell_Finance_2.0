"use client";

import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { ControlReport } from "../engine/controls";
import type { NegativeItem } from "../engine/negatives";
import { journalText } from "../journal-text";
import type { ChangeEntry } from "../server/repository";
import { NegativesPanel } from "./negatives-panel";

/** Contrôles avant validation et journal des modifications de la famille de versions. */
export function HistoryView({
  controls,
  changes,
  negatives,
  editable,
  busy,
  onConfirmNegatives,
}: {
  controls: ControlReport | null;
  changes: ChangeEntry[];
  negatives: NegativeItem[];
  editable: boolean;
  busy: boolean;
  onConfirmNegatives: (cells: string[], confirm: boolean, note: string | null) => Promise<void>;
}) {
  const t = useTranslations("mrr");
  const lang = useLocale() === "en" ? "en" : "fr";
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <NegativesPanel items={negatives} editable={editable} busy={busy} onConfirm={onConfirmNegatives} />
      <section className="glass p-4">
        <h2 className="font-heading text-base font-semibold text-ink">{t("history.controlsTitle")}</h2>
        <p className="mb-2 text-xs text-muted-foreground">{t("history.controlsHint")}</p>
        <ul className="divide-y">
          {controls?.controls.map((c) => (
            <li key={c.code} className="py-2.5 text-sm">
              <div className="flex items-center gap-2">
                <Badge variant={c.blocking ? "danger" : c.count ? "warning" : "success"}>{c.count}</Badge>
                <span className="text-ink">{c.label}</span>
              </div>
              {c.count > 0 && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {c.action} {c.details.slice(0, 5).join(" ; ")}
                </p>
              )}
            </li>
          ))}
        </ul>
      </section>
      <section className="glass p-4">
        <h2 className="font-heading text-base font-semibold text-ink">{t("history.journalTitle")}</h2>
        <p className="mb-2 text-xs text-muted-foreground">{t("history.journalHint")}</p>
        <ul className="max-h-[60vh] divide-y overflow-y-auto">
          {changes.map((c) => (
            <li key={c.id} className="py-2.5 text-sm">
              <p className="text-ink">{journalText(c, lang)}</p>
              <p className="text-xs text-muted-foreground">
                {c.versionNumber !== null && <Badge variant="secondary">v{c.versionNumber}</Badge>} {c.actor}{" "}
                ·{" "}
                {new Date(c.at).toLocaleString(lang === "en" ? "en-GB" : "fr-FR", {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
            </li>
          ))}
          {changes.length === 0 && (
            <li className="py-6 text-center text-sm text-muted-foreground">{t("history.noChanges")}</li>
          )}
        </ul>
      </section>
    </div>
  );
}
