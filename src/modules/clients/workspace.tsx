"use client";

import { Plus, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useFormat } from "@/i18n/use-format";
import { norm } from "@/lib/core/text";
import { clientsState, invoiceVatHints } from "./actions";
import { type ClientsState, CUSTOMER_STATUSES, type CustomerStatus, type InvoiceVatHint } from "./core/types";
import { CleanupPanel } from "./ui/cleanup-panel";
import { CustomerSheet } from "./ui/customer-sheet";
import { HistoryPanel } from "./ui/history-panel";
import { ImportPanel } from "./ui/import-panel";
import { FIELD, vatLabel } from "./ui/shared";

const STATUS_VARIANT: Record<CustomerStatus, "success" | "info" | "secondary"> = {
  active: "success",
  prospect: "info",
  inactive: "secondary",
};
const TABS = ["list", "cleanup", "import", "history"] as const;

export function ClientsWorkspace({ initial, canEdit }: { initial: ClientsState; canEdit: boolean }) {
  const t = useTranslations("clients");
  const f = useFormat();
  const [state, setState] = useState(initial);
  const [tab, setTab] = useState<(typeof TABS)[number]>("list");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<CustomerStatus | "all">("all");
  const [onlyGaps, setOnlyGaps] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hints, setHints] = useState<Record<string, InvoiceVatHint> | null>(null);

  const refresh = useCallback(async () => setState(await clientsState()), []);

  // Dernières TVA facturées : chargées à la première ouverture d'une fiche (lecture lourde de Fact_Revenue).
  useEffect(() => {
    if (selected === null || selected === "new" || hints !== null) return;
    void invoiceVatHints().then((r) => setHints(r.hints));
  }, [selected, hints]);

  const incomplete = useMemo(
    () => state.customers.filter((c) => c.gaps.length > 0).length,
    [state.customers],
  );
  const activeCount = useMemo(
    () => state.customers.filter((c) => c.status === "active").length,
    [state.customers],
  );

  const rows = useMemo(() => {
    const q = norm(query);
    return state.customers.filter((c) => {
      if (status !== "all" && c.status !== status) return false;
      if (onlyGaps && c.gaps.length === 0) return false;
      if (q === "") return true;
      return norm([c.name, c.billableCustomerName, ...c.aliasNames, ...c.projectCodes].join(" ")).includes(q);
    });
  }, [state.customers, query, status, onlyGaps]);

  return (
    <>
      <PageHeader
        title={t("metaTitle")}
        description={t("description")}
        actions={
          canEdit ? (
            <Button onClick={() => setSelected("new")}>
              <Plus aria-hidden /> {t("actions.newCustomer")}
            </Button>
          ) : undefined
        }
      />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={t("kpi.active")}
          value={activeCount}
          context={t("kpi.activeContext", { total: state.customers.length })}
        />
        <KpiCard
          label={t("kpi.incomplete")}
          value={incomplete}
          context={t("kpi.incompleteContext")}
          tone={incomplete > 0 ? "brand" : "neutral"}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => {
            setTab("list");
            setOnlyGaps(true);
          }}
        />
        <KpiCard
          label={t("kpi.duplicates")}
          value={state.duplicates.length}
          context={t("kpi.duplicatesContext")}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => setTab("cleanup")}
        />
        <KpiCard
          label={t("kpi.unmatched")}
          value={state.unmatchedMrrClients.length}
          context={t("kpi.unmatchedContext")}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => setTab("cleanup")}
        />
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as (typeof TABS)[number])}>
        <TabsList variant="line" className="mb-4 h-9 border-b">
          {TABS.map((key) => (
            <TabsTrigger key={key} value={key} className="flex-none px-3">
              {t(`tabs.${key}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {tab === "list" && (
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
                placeholder={t("list.search")}
                aria-label={t("list.search")}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <select
              className={`${FIELD} w-48`}
              aria-label={t("list.columns.status")}
              value={status}
              onChange={(e) => setStatus(e.target.value as CustomerStatus | "all")}
            >
              <option value="all">{t("list.statusAll")}</option>
              {CUSTOMER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-sm text-ink-2">
              <Switch checked={onlyGaps} onCheckedChange={setOnlyGaps} />
              {t("list.onlyIncomplete")}
            </label>
            <span className="ml-auto text-xs text-muted-foreground">
              {t("list.count", { count: rows.length })}
            </span>
          </div>

          {state.customers.length === 0 ? (
            <div className="space-y-3 py-8 text-center">
              <p className="font-medium text-ink">{t("list.empty")}</p>
              <p className="mx-auto max-w-lg text-sm text-muted-foreground">{t("list.emptyHint")}</p>
              {canEdit && (
                <Button variant="outline" onClick={() => setTab("import")}>
                  {t("list.goImport")}
                </Button>
              )}
            </div>
          ) : rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("list.noMatch")}</p>
          ) : (
            <div className="max-h-[70vh] overflow-auto">
              <Table className="min-w-[960px]">
                <TableHeader className="sticky top-0 z-10 bg-popover">
                  <TableRow>
                    <TableHead>{t("list.columns.name")}</TableHead>
                    <TableHead>{t("list.columns.status")}</TableHead>
                    <TableHead>{t("list.columns.billable")}</TableHead>
                    <TableHead className="text-right">{t("list.columns.vat")}</TableHead>
                    <TableHead className="text-right">{t("list.columns.delay")}</TableHead>
                    <TableHead>{t("list.columns.lines")}</TableHead>
                    <TableHead className="text-right">{t("list.columns.nextBilling")}</TableHead>
                    <TableHead>{t("list.columns.gaps")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((c) => (
                    <TableRow key={c.id} className="cursor-pointer" onClick={() => setSelected(c.id)}>
                      <TableCell>
                        <button
                          type="button"
                          className="text-left font-medium text-ink hover:underline"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelected(c.id);
                          }}
                        >
                          {c.name}
                        </button>
                        {c.projectCodes.length > 0 && (
                          <div className="max-w-xs truncate text-xs text-muted-foreground">
                            {c.projectCodes.join(", ")}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[c.status]}>{t(`status.${c.status}`)}</Badge>
                      </TableCell>
                      <TableCell className="text-sm">{c.billableCustomerName ?? "—"}</TableCell>
                      <TableCell className="figure text-right">{vatLabel(c.vatRate, f)}</TableCell>
                      <TableCell className="figure text-right">{c.paymentDelayDays ?? "—"}</TableCell>
                      <TableCell className="text-sm">
                        {c.mrrLines + c.psLines === 0
                          ? "—"
                          : t("list.lines", { mrr: c.mrrLines, ps: c.psLines })}
                      </TableCell>
                      <TableCell className="figure text-right">
                        {c.nextFirstBilling ? f.date(c.nextFirstBilling) : "—"}
                      </TableCell>
                      <TableCell>
                        {c.gaps.length === 0 ? (
                          c.status === "active" ? (
                            <span className="text-xs text-muted-foreground">{t("list.complete")}</span>
                          ) : (
                            "—"
                          )
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {c.gaps.map((gap) => (
                              <Badge key={gap} variant="warning">
                                {t(`gaps.${gap}`)}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
      )}

      {tab === "cleanup" && (
        <CleanupPanel state={state} canEdit={canEdit} onState={setState} onOpen={(id) => setSelected(id)} />
      )}
      {tab === "import" && <ImportPanel canEdit={canEdit} onState={setState} />}
      {tab === "history" && <HistoryPanel />}

      <CustomerSheet
        target={selected}
        canEdit={canEdit}
        customers={state.customers}
        hint={selected && selected !== "new" ? (hints?.[selected] ?? null) : null}
        onClose={() => setSelected(null)}
        onSelect={setSelected}
        onState={setState}
        onRefresh={refresh}
      />
    </>
  );
}
