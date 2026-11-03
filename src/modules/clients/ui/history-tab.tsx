"use client";

import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import type { Format } from "@/lib/core/format";
import { clientsHistory } from "../actions";
import { formatTimestamp, vatLabel } from "./shared";
import { STICKY_HEAD, StickyTable } from "./sticky-table";

type Entry = Awaited<ReturnType<typeof clientsHistory>>[number];
type Translate = (key: string, values?: Record<string, string | number>) => string;

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number => (typeof value === "number" ? value : 0);

/** Champs modifiables en place, dans l'ordre d'affichage. */
const PATCH_FIELDS = [
  "frequency",
  "firstBillingDate",
  "vatRate",
  "paymentDelayDays",
  "billableCustomerId",
  "status",
  "dealStatus",
  "revenueCategory",
] as const;

/** Champs modifiés par une modification en place, avec la nouvelle valeur quand elle est parlante. */
function patchSummary(after: Record<string, unknown> | null, t: Translate, f: Format): string {
  if (!after) return "";
  const parts: string[] = [];
  for (const field of PATCH_FIELDS) {
    if (!(field in after)) continue;
    const value = after[field];
    let shown = "";
    if (field === "frequency") shown = value ? t(`frequencies.${text(value)}`) : "—";
    else if (field === "firstBillingDate") shown = f.date(text(value) || null);
    else if (field === "vatRate") shown = vatLabel(typeof value === "string" ? value : null, f);
    else if (field === "paymentDelayDays") shown = value === null ? "—" : String(value);
    else if (field === "status") shown = t(`lineStatus.${text(value)}`);
    else if (field === "billableCustomerId" && value === null) shown = t("history.inherited");
    const label = t(`history.fields.${field}`);
    parts.push(shown ? `${label} : ${shown}` : label);
  }
  return parts.join(" · ");
}

/** Résumé court d'une entrée du journal : le nom ou le code concerné, ou ce qui a changé. */
function detailOf(entry: Entry, t: Translate, f: Format): string {
  const before = record(entry.before);
  const after = record(entry.after);
  switch (entry.action) {
    case "end.merge":
    case "billable.merge":
      return t("history.detail.merge", { from: text(before?.from), into: text(before?.into) });
    case "alias.add":
      return text(after?.alias);
    case "alias.remove":
      return text(before?.alias);
    case "line.create":
    case "line.update":
      return [text(after?.longCode), text(after?.product)].filter(Boolean).join(" · ");
    case "line.delete":
      return [text(before?.longCode), text(before?.product)].filter(Boolean).join(" · ");
    case "line.patch":
      return patchSummary(after, t, f);
    case "line.bulk":
      return [t("history.detail.lines", { count: num(after?.lines) }), patchSummary(after, t, f)]
        .filter(Boolean)
        .join(" · ");
    case "completion.save":
      return [text(after?.customer), text(after?.projectCode)].filter(Boolean).join(" · ");
    case "seed.apply":
      return t("history.detail.seed", {
        ends: num(after?.endCreated),
        billables: num(after?.billableCreated),
        lines: num(after?.linesCreated),
        updated: num(after?.endUpdated) + num(after?.billableUpdated) + num(after?.linesUpdated),
      });
    default:
      return text(after?.name) || text(before?.name);
  }
}

/** Les clés de messages ne peuvent pas contenir de point : « end.create » devient « end_create ». */
const actionKey = (action: string) => action.replaceAll(".", "_");

/** Journal des modifications de la base clients (les 100 plus récentes), rechargé à chaque ouverture. */
export function HistoryTab({ active }: { active: boolean }) {
  const t = useTranslations("clients");
  const f = useFormat();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setEntries(await clientsHistory());
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  return (
    <section className="glass space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("history.title")}</h2>
          <p className="text-xs text-muted-foreground">{t("history.description")}</p>
        </div>
        <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden /> {t("history.refresh")}
        </Button>
      </div>
      {failed ? (
        <p className="text-sm text-muted-foreground">{t("history.failed")}</p>
      ) : entries === null ? (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("history.empty")}</p>
      ) : (
        <StickyTable caption={t("history.title")} tableClassName="min-w-[720px]">
          <TableHeader>
            <TableRow className="border-b-0 hover:bg-transparent">
              <TableHead className={STICKY_HEAD}>{t("history.columns.date")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("history.columns.actor")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("history.columns.action")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("history.columns.detail")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => {
              const key = `history.actions.${actionKey(entry.action)}`;
              const detail = detailOf(entry, t, f);
              return (
                <TableRow key={entry.id}>
                  <TableCell className="figure text-xs">{formatTimestamp(entry.at)}</TableCell>
                  <TableCell className="text-xs">{entry.actor}</TableCell>
                  <TableCell>{t.has(key) ? t(key) : entry.action}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    <span className="block max-w-[420px] truncate" title={detail}>
                      {detail}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </StickyTable>
      )}
    </section>
  );
}
