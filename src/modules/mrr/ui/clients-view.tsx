"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type Dec, ZERO } from "@/lib/core/money";
import { norm } from "@/lib/core/text";
import { cn } from "@/lib/utils";
import type { MrrLine } from "../engine/model";
import { type ClientBridge, clientBridges, type ScenarioComputation } from "../engine/scenario";
import { MOVEMENT_DOT } from "./charts";
import { signClass } from "./format";
import { useAmounts } from "./use-amounts";

const MOVEMENTS = ["newMrr", "reactivation", "upsell", "downsell", "churn"] as const;
const MOVEMENT_TYPE = {
  newMrr: "New",
  reactivation: "Reactivation",
  upsell: "Upsell",
  downsell: "Downsell",
  churn: "Churn",
} as const;

/**
 * Pont du MRR de l'exercice par client : ouverture, mouvements cumulés, clôture, avec une ligne de
 * total égale au pont mensuel. Lecture seule ; les mouvements se modifient depuis le tableau de bord.
 */
export function ClientsView({
  lines,
  computed,
  year,
}: {
  lines: MrrLine[];
  computed: ScenarioComputation;
  year: number;
}) {
  const t = useTranslations("mrr.clients");
  const { int } = useAmounts();
  const [query, setQuery] = useState("");
  const clients = useMemo(() => clientBridges(computed, lines, year), [computed, lines, year]);
  const needle = norm(query);
  const shown = needle ? clients.filter((c) => norm(c.client).includes(needle)) : clients;

  const total = (pick: (c: ClientBridge) => Dec) => shown.reduce((acc, c) => acc.plus(pick(c)), ZERO);
  const cell = (value: Dec) => (value.toDecimalPlaces(0).eq(ZERO) ? "—" : int(value));

  return (
    <section className="glass p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-heading text-base font-semibold text-ink">{t("title", { year })}</h2>
          <p className="text-xs text-muted-foreground">{t("hint")}</p>
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label={t("searchLabel")}
            placeholder={t("searchPlaceholder")}
            className="w-64 pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {clients.length === 0 ? t("empty") : t("emptySearch")}
        </p>
      ) : (
        <div className="max-h-[70vh] overflow-auto rounded-lg border">
          <Table className="min-w-[900px]">
            <TableHeader className="sticky top-0 z-10 bg-popover">
              <TableRow>
                <TableHead className="sticky left-0 z-20 min-w-56 bg-popover">{t("client")}</TableHead>
                <TableHead className="text-right">{t("lines")}</TableHead>
                <TableHead className="text-right">{t("opening", { year })}</TableHead>
                {MOVEMENTS.map((key) => (
                  <TableHead key={key} className="text-right">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="size-2 rounded-full"
                        style={{ background: MOVEMENT_DOT[MOVEMENT_TYPE[key]] }}
                        aria-hidden
                      />
                      {MOVEMENT_TYPE[key]}
                    </span>
                  </TableHead>
                ))}
                <TableHead className="text-right">{t("closing", { year })}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((c) => (
                <TableRow key={c.key}>
                  <TableCell className="sticky left-0 z-10 min-w-56 bg-popover/95 font-medium text-ink">
                    <span className="block truncate">{c.client}</span>
                  </TableCell>
                  <TableCell className="figure text-right text-muted-foreground">{c.lines}</TableCell>
                  <TableCell className="figure text-right text-muted-foreground">{cell(c.opening)}</TableCell>
                  {MOVEMENTS.map((key) => (
                    <TableCell key={key} className={cn("figure text-right", signClass(c[key]))}>
                      {cell(c[key])}
                    </TableCell>
                  ))}
                  <TableCell className="figure text-right font-medium text-ink">{cell(c.closing)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="sticky left-0 z-10 bg-popover/95 font-medium text-ink">
                  {t("total", { count: shown.length })}
                </TableCell>
                <TableCell className="figure text-right text-muted-foreground">
                  {shown.reduce((acc, c) => acc + c.lines, 0)}
                </TableCell>
                <TableCell className="figure text-right text-muted-foreground">
                  {cell(total((c) => c.opening))}
                </TableCell>
                {MOVEMENTS.map((key) => {
                  const sum = total((c) => c[key]);
                  return (
                    <TableCell key={key} className={cn("figure text-right", signClass(sum))}>
                      {cell(sum)}
                    </TableCell>
                  );
                })}
                <TableCell className="figure text-right font-medium text-ink">
                  {cell(total((c) => c.closing))}
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      )}
    </section>
  );
}
