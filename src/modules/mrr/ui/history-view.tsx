"use client";

import { Badge } from "@/components/ui/badge";
import type { ControlReport } from "../engine/controls";
import type { ChangeEntry } from "../server/repository";

/** Contrôles avant validation et journal des modifications de la famille de versions. */
export function HistoryView({
  controls,
  changes,
}: {
  controls: ControlReport | null;
  changes: ChangeEntry[];
}) {
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <section className="glass p-4">
        <h2 className="font-heading text-base font-semibold text-ink">Contrôles avant validation</h2>
        <p className="mb-2 text-xs text-muted-foreground">
          Une anomalie bloquante empêche de valider la version ; les autres sont des avertissements.
        </p>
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
        <h2 className="font-heading text-base font-semibold text-ink">Journal des modifications</h2>
        <p className="mb-2 text-xs text-muted-foreground">
          Toutes les versions de ce MRR, de la plus récente à la plus ancienne.
        </p>
        <ul className="max-h-[60vh] divide-y overflow-y-auto">
          {changes.map((c) => (
            <li key={c.id} className="py-2.5 text-sm">
              <p className="text-ink">{c.summary}</p>
              <p className="text-xs text-muted-foreground">
                {c.versionNumber !== null && <Badge variant="secondary">v{c.versionNumber}</Badge>} {c.actor}{" "}
                · {new Date(c.at).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" })}
              </p>
            </li>
          ))}
          {changes.length === 0 && (
            <li className="py-6 text-center text-sm text-muted-foreground">Aucune modification.</li>
          )}
        </ul>
      </section>
    </div>
  );
}
