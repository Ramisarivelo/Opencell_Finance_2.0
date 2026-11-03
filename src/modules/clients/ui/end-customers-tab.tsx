"use client";

import { Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { norm } from "@/lib/core/text";
import { cn } from "@/lib/utils";
import { END_STATUSES, type EndCustomerStatus, type EndCustomerSummary } from "../core/types";
import { END_STATUS_VARIANT, FIELD } from "./shared";
import { STICKY_HEAD, StickyTable } from "./sticky-table";

const MAX_PILLS = 4;

/** Codes courts de facturation d'un client final (SUIDF, PSIDF…), au plus quelques pastilles. */
export function CodePills({ codes }: { codes: string[] }) {
  if (codes.length === 0) return <span>—</span>;
  const shown = codes.slice(0, MAX_PILLS);
  const hidden = codes.length - shown.length;
  return (
    <div className="flex flex-wrap gap-1">
      {shown.map((code) => (
        <Badge key={code} variant="secondary" className="figure">
          {code}
        </Badge>
      ))}
      {hidden > 0 && (
        <Badge variant="outline" title={codes.slice(MAX_PILLS).join(", ")}>
          +{hidden}
        </Badge>
      )}
    </div>
  );
}

/** Clients finaux : une ligne par client qui utilise le produit ; la fiche s'ouvre au clic. */
export function EndCustomersTab({
  customers,
  canEdit,
  onOpen,
  onGoImport,
}: {
  customers: EndCustomerSummary[];
  canEdit: boolean;
  onOpen: (id: string) => void;
  onGoImport: () => void;
}) {
  const t = useTranslations("clients");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<EndCustomerStatus | "all">("all");
  const [onlyGaps, setOnlyGaps] = useState(false);

  // Texte de recherche calculé une fois par jeu de données, pas à chaque frappe.
  const index = useMemo(
    () =>
      customers.map((customer) => ({
        customer,
        text: norm(
          [
            customer.name,
            customer.shortCode,
            customer.groupName,
            customer.billableName,
            ...customer.aliasNames,
            ...customer.codes,
          ].join(" "),
        ),
      })),
    [customers],
  );

  const rows = useMemo(() => {
    const needle = norm(query);
    return index
      .filter(({ customer, text }) => {
        if (status !== "all" && customer.status !== status) return false;
        if (onlyGaps && customer.gapLines === 0) return false;
        return needle === "" || text.includes(needle);
      })
      .map(({ customer }) => customer);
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
            placeholder={t("endCustomers.search")}
            aria-label={t("endCustomers.search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <select
          className={cn(FIELD, "w-48")}
          aria-label={t("endCustomers.columns.status")}
          value={status}
          onChange={(event) => setStatus(event.target.value as EndCustomerStatus | "all")}
        >
          <option value="all">{t("endCustomers.statusAll")}</option>
          {END_STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`status.${value}`)}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-ink-2">
          <Switch checked={onlyGaps} onCheckedChange={setOnlyGaps} />
          {t("endCustomers.onlyGaps")}
        </label>
        <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
          {t("endCustomers.count", { count: rows.length })}
        </span>
      </div>

      {customers.length === 0 ? (
        <div className="space-y-3 py-8 text-center">
          <p className="font-medium text-ink">{t("endCustomers.empty")}</p>
          <p className="mx-auto max-w-lg text-sm text-muted-foreground">{t("endCustomers.emptyHint")}</p>
          {canEdit && (
            <Button variant="outline" onClick={onGoImport}>
              {t("endCustomers.goImport")}
            </Button>
          )}
        </div>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("endCustomers.noMatch")}</p>
      ) : (
        <StickyTable caption={t("endCustomers.caption")} tableClassName="min-w-[1100px]">
          <TableHeader>
            <TableRow className="border-b-0 hover:bg-transparent">
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.name")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.status")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.shortCode")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.group")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.country")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.billable")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.codes")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.lines")}</TableHead>
              <TableHead className={STICKY_HEAD}>{t("endCustomers.columns.gaps")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((customer) => (
              <TableRow key={customer.id} className="cursor-pointer" onClick={() => onOpen(customer.id)}>
                <TableCell>
                  <button
                    type="button"
                    className="block max-w-[260px] truncate text-left font-medium text-ink hover:underline"
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpen(customer.id);
                    }}
                  >
                    {customer.name}
                  </button>
                  {customer.aliasNames.length > 0 && (
                    <div
                      className="max-w-[260px] truncate text-xs text-muted-foreground"
                      title={customer.aliasNames.join(", ")}
                    >
                      {customer.aliasNames.join(", ")}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={END_STATUS_VARIANT[customer.status]}>
                    {t(`status.${customer.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="figure">{customer.shortCode ?? "—"}</TableCell>
                <TableCell>{customer.groupName ?? "—"}</TableCell>
                <TableCell>{customer.country ?? "—"}</TableCell>
                <TableCell>{customer.billableName ?? "—"}</TableCell>
                <TableCell>
                  <CodePills codes={customer.codes} />
                </TableCell>
                <TableCell>
                  {customer.mrrLines + customer.psLines === 0
                    ? "—"
                    : t("endCustomers.lines", { mrr: customer.mrrLines, ps: customer.psLines })}
                </TableCell>
                <TableCell>
                  {customer.gapLines > 0 ? (
                    <Badge variant="warning">
                      {t("endCustomers.gapBadge", { count: customer.gapLines })}
                    </Badge>
                  ) : customer.mrrLines + customer.psLines > 0 ? (
                    <span className="text-xs text-muted-foreground">{t("endCustomers.complete")}</span>
                  ) : (
                    "—"
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </StickyTable>
      )}
    </section>
  );
}
