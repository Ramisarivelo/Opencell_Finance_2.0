"use client";

import { Check, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/i18n/use-format";
import { norm } from "@/lib/core/text";
import { projectLabel } from "../engine/model";
import type { NegativeItem } from "../engine/negatives";

type Show = "all" | "pending" | "confirmed";

/**
 * MRR négatifs de la version : question « s'agit-il d'un avoir ? » avec confirmation par ligne ou pour
 * l'ensemble des lignes filtrées. Un MRR négatif n'est jamais bloquant.
 */
export function NegativesPanel({
  items,
  editable,
  busy,
  onConfirm,
}: {
  items: NegativeItem[];
  editable: boolean;
  busy: boolean;
  onConfirm: (cells: string[], confirm: boolean, note: string | null) => Promise<void>;
}) {
  const t = useTranslations("mrr");
  const f = useFormat();
  const [show, setShow] = useState<Show>("pending");
  const [query, setQuery] = useState("");
  const [note, setNote] = useState("");

  const filtered = useMemo(() => {
    const q = norm(query);
    return items.filter((item) => {
      if (show === "pending" && item.ack) return false;
      if (show === "confirmed" && !item.ack) return false;
      if (!q) return true;
      return norm(
        `${item.scenarioCode} ${item.client} ${item.projectCode} ${item.projectName ?? ""} ${item.product} ${item.month}`,
      ).includes(q);
    });
  }, [items, show, query]);
  const pendingFiltered = filtered.filter((item) => !item.ack);

  return (
    <section className="glass p-4 xl:col-span-2" id="mrr-negatives" data-testid="negatives-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">
            {t("history.negatives.title")} · {t("history.negatives.question")}
          </h2>
          <p className="mb-2 text-xs text-muted-foreground">{t("history.negatives.hint")}</p>
        </div>
        {editable && pendingFiltered.length > 0 && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              onConfirm(
                pendingFiltered.map((i) => i.key),
                true,
                note.trim() || null,
              )
            }
          >
            <Check aria-hidden /> {t("history.negatives.confirmAll", { count: pendingFiltered.length })}
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">{t("history.negatives.empty")}</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Input
              className="h-8 w-72"
              value={query}
              placeholder={t("history.negatives.filter")}
              aria-label={t("history.negatives.filter")}
              onChange={(e) => setQuery(e.target.value)}
            />
            {editable && (
              <Input
                className="h-8 w-60"
                value={note}
                maxLength={300}
                placeholder={t("history.negatives.note")}
                aria-label={t("history.negatives.note")}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
            <fieldset className="flex gap-1 border-0 p-0" aria-label={t("history.negatives.show")}>
              {(["pending", "confirmed", "all"] as const).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={show === key ? "secondary" : "ghost"}
                  aria-pressed={show === key}
                  onClick={() => setShow(key)}
                >
                  {t(
                    key === "all"
                      ? "history.negatives.showAll"
                      : key === "pending"
                        ? "history.negatives.showPending"
                        : "history.negatives.showConfirmed",
                  )}
                </Button>
              ))}
            </fieldset>
          </div>
          {!editable && <p className="mb-2 text-xs text-info">{t("history.negatives.readOnly")}</p>}
          {filtered.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">
              {items.every((i) => i.ack) ? t("history.negatives.allConfirmed") : t("history.negatives.empty")}
            </p>
          ) : (
            <div className="max-h-[50vh] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-background text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1.5 pr-3 font-medium">{t("history.negatives.columns.scenario")}</th>
                    <th className="pr-3 font-medium">{t("history.negatives.columns.client")}</th>
                    <th className="pr-3 font-medium">{t("history.negatives.columns.project")}</th>
                    <th className="pr-3 font-medium">{t("history.negatives.columns.product")}</th>
                    <th className="pr-3 font-medium">{t("history.negatives.columns.month")}</th>
                    <th className="pr-3 text-right font-medium">{t("history.negatives.columns.amount")}</th>
                    <th className="pr-3 font-medium">{t("history.negatives.columns.status")}</th>
                    <th className="text-right font-medium">{t("history.negatives.columns.actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {filtered.map((item) => (
                    <tr key={item.key} data-testid="negative-row">
                      <td className="py-1.5 pr-3">{item.scenarioCode}</td>
                      <td className="pr-3">{item.client}</td>
                      <td className="pr-3">{projectLabel(item.projectCode, item.projectName)}</td>
                      <td className="pr-3">{item.product}</td>
                      <td className="pr-3">
                        {f.month(item.month)}{" "}
                        <span className="text-xs text-muted-foreground">
                          {t(item.actual ? "history.negatives.actual" : "history.negatives.forecast")}
                        </span>
                      </td>
                      <td className="figure pr-3 text-right text-destructive">{f.money(item.amount, 2)}</td>
                      <td className="pr-3">
                        {item.ack ? (
                          <Badge
                            variant="success"
                            title={t("history.negatives.confirmedBy", {
                              who: item.ack.confirmedBy,
                              date: f.date(item.ack.confirmedAt.slice(0, 10)),
                            })}
                          >
                            {t("history.negatives.confirmed")}
                          </Badge>
                        ) : (
                          <Badge variant="warning">{t("history.negatives.pending")}</Badge>
                        )}
                      </td>
                      <td className="text-right">
                        {editable &&
                          (item.ack ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy}
                              onClick={() => onConfirm([item.key], false, null)}
                            >
                              <Undo2 aria-hidden /> {t("history.negatives.unconfirm")}
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => onConfirm([item.key], true, note.trim() || null)}
                            >
                              <Check aria-hidden /> {t("history.negatives.confirm")}
                            </Button>
                          ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
