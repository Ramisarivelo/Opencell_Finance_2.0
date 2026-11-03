"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import { clientsHistory } from "../actions";

type Entry = Awaited<ReturnType<typeof clientsHistory>>[number];

/** Résumé court d'une entrée du journal : le nom ou le code concerné, ou les compteurs d'un amorçage. */
function detailOf(entry: Entry, t: (key: string, values?: Record<string, number>) => string): string {
  const data = (entry.after ?? entry.before) as Record<string, unknown> | null;
  if (!data) return "";
  if (entry.action === "seed.apply") {
    const n = (key: string) => Number(data[key] ?? 0);
    return t("seedDetail", {
      customers: n("customersCreated"),
      updated: n("customersUpdated"),
      lines: n("linesCreated"),
    });
  }
  if (typeof data.name === "string") return data.name;
  if (typeof data.alias === "string") return data.alias;
  if (typeof data.merged === "string") return data.merged;
  const code = typeof data.projectCode === "string" ? data.projectCode : "";
  const product = typeof data.product === "string" ? data.product : "";
  return [code, product].filter(Boolean).join(" · ");
}

/** Les clés de messages ne peuvent pas contenir de point : « customer.create » devient « customer_create ». */
const actionKey = (action: string) => action.replaceAll(".", "_");

export function HistoryPanel() {
  const t = useTranslations("clients.history");
  const f = useFormat();
  const [entries, setEntries] = useState<Entry[] | null>(null);

  useEffect(() => {
    void clientsHistory().then(setEntries);
  }, []);

  return (
    <section className="glass p-4">
      <h2 className="mb-3 font-heading text-base font-semibold text-ink">{t("title")}</h2>
      {entries === null ? null : entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <Table className="min-w-[640px]">
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.date")}</TableHead>
                <TableHead>{t("columns.actor")}</TableHead>
                <TableHead>{t("columns.action")}</TableHead>
                <TableHead>{t("columns.detail")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="figure whitespace-nowrap text-xs">
                    {f.date(entry.at.slice(0, 10))} {entry.at.slice(11, 16)}
                  </TableCell>
                  <TableCell className="text-xs">{entry.actor}</TableCell>
                  <TableCell>
                    {t.has(`actions.${actionKey(entry.action)}`)
                      ? t(`actions.${actionKey(entry.action)}`)
                      : entry.action}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">{detailOf(entry, t)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
