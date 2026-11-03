"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useFormat } from "@/i18n/use-format";
import { norm } from "@/lib/core/text";
import { cn } from "@/lib/utils";
import { BILLABLE_STATUSES, type BillableStatus, type BillableSummary } from "../core/types";
import { BILLABLE_STATUS_VARIANT, FIELD, vatLabel } from "./shared";
import { STICKY_HEAD, StickyTable } from "./sticky-table";

const MAX_PILLS = 3;

/** Clients finaux facturés : quelques pastilles, le reste en « +n » (liste complète en infobulle). */
function EndPills({ names }: { names: string[] }) {
  if (names.length === 0) return <span>—</span>;
  const shown = names.slice(0, MAX_PILLS);
  const hidden = names.length - shown.length;
  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((name) => (
        <Badge key={name} variant="secondary" className="max-w-[160px]" title={name}>
          <span className="truncate">{name}</span>
        </Badge>
      ))}
      {hidden > 0 && (
        <Badge variant="outline" title={names.slice(MAX_PILLS).join(", ")}>
          +{hidden}
        </Badge>
      )}
    </div>
  );
}

/** Clients facturés : l'entité à qui l'on envoie les factures (≈ client Pennylane). */
export function BillablesTab({
  billables,
  canEdit,
  onOpen,
  onGoImport,
}: {
  billables: BillableSummary[];
  canEdit: boolean;
  onOpen: (id: string) => void;
  onGoImport: () => void;
}) {
  const t = useTranslations("clients");
  const f = useFormat();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<BillableStatus | "all">("all");
  const [onlyGaps, setOnlyGaps] = useState(false);

  const index = useMemo(
    () =>
      billables.map((billable) => ({
        billable,
        text: norm(
          [
            billable.name,
            billable.legalName,
            billable.pennylaneCustomerId,
            ...billable.aliasNames,
            ...billable.endCustomerNames,
          ].join(" "),
        ),
      })),
    [billables],
  );

  const rows = useMemo(() => {
    const needle = norm(query);
    return index
      .filter(({ billable, text }) => {
        if (status !== "all" && billable.status !== status) return false;
        if (onlyGaps && billable.gaps.length === 0) return false;
        return needle === "" || text.includes(needle);
      })
      .map(({ billable }) => billable);
  }, [index, query, status, onlyGaps]);

  return (
    <section className="glass space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-64 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            className="pl-9"
            value={query}
            placeholder={t("billables.search")}
            aria-label={t("billables.search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <select
          className={cn(FIELD, "w-48")}
          aria-label={t("billables.columns.status")}
          value={status}
          onChange={(event) => setStatus(event.target.value as BillableStatus | "all")}
        >
          <option value="all">{t("billables.statusAll")}</option>
          {BILLABLE_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`status.${value}`)}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-ink-2">
          <Switch checked={onlyGaps} onCheckedChange={setOnlyGaps} />
          {t("billables.onlyGaps")}
        </label>
        <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
          {t("billables.count", { count: rows.length })}
        </span>
      </div>

      {billables.length === 0 ? (
        <div className="space-y-3 py-8 text-center">
          <p className="font-medium text-ink">{t("billables.empty")}</p>
          <p className="mx-auto max-w-lg text-sm text-muted-foreground">{t("billables.emptyHint")}</p>
          {canEdit && (
            <Button variant="outline" onClick={onGoImport}>
              {t("billables.goImport")}
            </Button>
          )}
        </div>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("billables.noMatch")}</p>
      ) : (
        <StickyTable caption={t("billables.caption")} tableClassName="min-w-[1200px]">
          <TableHeader>
            <TableRow className="border-b-0 hover:bg-transparent">
              <TableHead className={STICKY_HEAD}>{t("billables.columns.name")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("billables.columns.status")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("billables.columns.pennylane")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("billables.columns.country")}</TableHead>
              <TableHead className={cn(STICKY_HEAD, "text-right")}>{t("billables.columns.vat")}</TableHead>
              <TableHead className={cn(STICKY_HEAD, "text-right")}>{t("billables.columns.delay")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("billables.columns.ends")}</TableHead>
              <TableHead className={cn(STICKY_HEAD, "text-right")}>{t("billables.columns.lines")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("billables.columns.gaps")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((billable) => {
              const sub = [
                billable.legalName && billable.legalName !== billable.name ? billable.legalName : null,
                ...billable.aliasNames,
              ]
                .filter(Boolean)
                .join(", ");
              return (
                <TableRow key={billable.id} className="cursor-pointer" onClick={() => onOpen(billable.id)}>
                  <TableCell>
                    <button
                      type="button"
                      className="block max-w-[260px] truncate text-left font-medium text-ink hover:underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpen(billable.id);
                      }}
                    >
                      {billable.name}
                    </button>
                    {sub !== "" && (
                      <div className="max-w-[260px] truncate text-xs text-muted-foreground" title={sub}>
                        {sub}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={BILLABLE_STATUS_VARIANT[billable.status]}>
                      {t(`status.${billable.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="figure text-xs">{billable.pennylaneCustomerId ?? "—"}</TableCell>
                  <TableCell>{billable.country ?? "—"}</TableCell>
                  <TableCell className="text-right">
                    <span className="figure">{vatLabel(billable.vatRate, f)}</span>
                    {billable.vatRegime && (
                      <div className="text-xs text-muted-foreground">
                        {t(`regimes.${billable.vatRegime}`)}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="figure text-right">{billable.paymentDelayDays ?? "—"}</TableCell>
                  <TableCell>
                    <EndPills names={billable.endCustomerNames} />
                  </TableCell>
                  <TableCell className="figure text-right">{billable.lineCount || "—"}</TableCell>
                  <TableCell>
                    {billable.gaps.length === 0 ? (
                      "—"
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {billable.gaps.map((gap) => (
                          <Badge key={gap} variant="warning">
                            {t(`gaps.${gap}`)}
                          </Badge>
                        ))}
                      </div>
                    )}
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
