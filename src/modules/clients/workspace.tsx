"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import { KpiCard } from "@/components/shell/kpi-card";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { clientsState } from "./actions";
import type { ClientsState, LineFilter } from "./core/types";
import { BillableSheet } from "./ui/billable-sheet";
import { BillablesTab } from "./ui/billables-tab";
import { BuildPanel } from "./ui/build-panel";
import { EndCustomerSheet } from "./ui/end-customer-sheet";
import { EndCustomersTab } from "./ui/end-customers-tab";
import { ExcelPanel } from "./ui/excel-panel";
import { HistoryTab } from "./ui/history-tab";
import { LinesGrid } from "./ui/lines-grid";
import { MatchingTab } from "./ui/matching-tab";

const TABS = ["lines", "end", "billable", "matching", "import", "history"] as const;
type TabKey = (typeof TABS)[number];

/**
 * Base clients : trois fiches distinctes (client final, client facturé, ligne de facturation) comme dans
 * Fact_Revenue. Les lignes se modifient directement dans le tableau ; les fiches des clients s'ouvrent à droite.
 */
export function ClientsWorkspace({ initial, canEdit }: { initial: ClientsState; canEdit: boolean }) {
  const t = useTranslations("clients");
  const [state, setState] = useState(initial);
  const [tab, setTab] = useState<TabKey>("lines");
  // Fiche ouverte : identifiant, "new" pour une création, null = fermée.
  const [endTarget, setEndTarget] = useState<string | null>(null);
  const [billableTarget, setBillableTarget] = useState<string | null>(null);
  // Filtre initial du tableau des lignes ; la clé le remonte quand un indicateur le change.
  const [lineFilter, setLineFilter] = useState<LineFilter>({});
  const [gridKey, setGridKey] = useState(0);
  // Les données ont été modifiées hors du tableau (fiche, fusion, import) : il recharge sa page.
  const [reloadToken, setReloadToken] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setState(await clientsState());
    } catch {
      // Session expirée ou réseau : les compteurs seront actualisés à la prochaine action.
    }
  }, []);
  const apply = useCallback((next: ClientsState) => {
    setState(next);
    setReloadToken((n) => n + 1);
  }, []);
  const changed = useCallback(() => {
    void refresh();
    setReloadToken((n) => n + 1);
  }, [refresh]);

  const openEnd = useCallback((id: string) => {
    setBillableTarget(null);
    setEndTarget(id);
  }, []);
  const openBillable = useCallback((id: string) => {
    setEndTarget(null);
    setBillableTarget(id);
  }, []);
  const goLines = useCallback((filter: LineFilter) => {
    setLineFilter(filter);
    setGridKey((k) => k + 1);
    setTab("lines");
  }, []);
  const goImport = useCallback(() => setTab("import"), []);

  const activeEnd = useMemo(
    () => state.endCustomers.filter((c) => c.status === "active").length,
    [state.endCustomers],
  );
  const billablesWithoutVat = useMemo(
    () => state.billables.filter((b) => b.vatRate === null).length,
    [state.billables],
  );
  const toMatch =
    state.duplicates.end.length + state.duplicates.billable.length + state.unmatchedMrrClients.length;

  const headerAction =
    canEdit && tab === "end" ? (
      <Button onClick={() => setEndTarget("new")}>
        <Plus aria-hidden /> {t("actions.newEnd")}
      </Button>
    ) : canEdit && tab === "billable" ? (
      <Button onClick={() => setBillableTarget("new")}>
        <Plus aria-hidden /> {t("actions.newBillable")}
      </Button>
    ) : undefined;

  return (
    <>
      <PageHeader title={t("metaTitle")} description={t("description")} actions={headerAction} />

      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label={t("kpi.activeEnd")}
          value={activeEnd}
          context={t("kpi.activeEndContext", { total: state.endCustomers.length })}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => setTab("end")}
          onKeyDown={(e) => e.key === "Enter" && setTab("end")}
        />
        <KpiCard
          label={t("kpi.billables")}
          value={state.billables.length}
          context={t("kpi.billablesContext", { count: billablesWithoutVat })}
          tone={billablesWithoutVat > 0 ? "brand" : "neutral"}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => setTab("billable")}
          onKeyDown={(e) => e.key === "Enter" && setTab("billable")}
        />
        <KpiCard
          label={t("kpi.gaps")}
          value={state.gapLines}
          context={t("kpi.gapsContext", { total: state.lineCount })}
          tone={state.gapLines > 0 ? "brand" : "neutral"}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => goLines({ gap: "any", status: "active" })}
          onKeyDown={(e) => e.key === "Enter" && goLines({ gap: "any", status: "active" })}
        />
        <KpiCard
          label={t("kpi.match")}
          value={toMatch}
          context={t("kpi.matchContext")}
          tone={toMatch > 0 ? "brand" : "neutral"}
          interactive
          role="button"
          tabIndex={0}
          onClick={() => setTab("matching")}
          onKeyDown={(e) => e.key === "Enter" && setTab("matching")}
        />
      </div>

      <Tabs value={tab} onValueChange={(value) => setTab(value as TabKey)}>
        <TabsList variant="line" className="mb-4 h-9 border-b">
          {TABS.map((key) => (
            <TabsTrigger key={key} value={key} className="flex-none px-3">
              {t(`tabs.${key}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {tab === "lines" && (
        <LinesGrid
          key={gridKey}
          canEdit={canEdit}
          endCustomers={state.endCustomers}
          billables={state.billables}
          initialFilter={lineFilter}
          onChanged={() => void refresh()}
          reloadToken={reloadToken}
          onOpenEnd={openEnd}
          onGoImport={goImport}
        />
      )}
      {tab === "end" && (
        <EndCustomersTab
          customers={state.endCustomers}
          canEdit={canEdit}
          onOpen={openEnd}
          onGoImport={goImport}
        />
      )}
      {tab === "billable" && (
        <BillablesTab
          billables={state.billables}
          canEdit={canEdit}
          onOpen={openBillable}
          onGoImport={goImport}
        />
      )}
      {tab === "matching" && (
        <MatchingTab
          state={state}
          canEdit={canEdit}
          onOpenEnd={openEnd}
          onOpenBillable={openBillable}
          onState={apply}
        />
      )}
      {tab === "import" && (
        <div className="space-y-6">
          <BuildPanel snapshot={state.snapshot} canEdit={canEdit} onState={apply} onRefreshed={refresh} />
          <ExcelPanel canEdit={canEdit} onState={apply} />
        </div>
      )}
      {tab === "history" && <HistoryTab active />}

      <EndCustomerSheet
        target={endTarget}
        canEdit={canEdit}
        state={state}
        onClose={() => setEndTarget(null)}
        onState={apply}
        onSelect={setEndTarget}
        onOpenBillable={openBillable}
        onChanged={changed}
      />
      <BillableSheet
        target={billableTarget}
        canEdit={canEdit}
        state={state}
        onClose={() => setBillableTarget(null)}
        onState={apply}
        onSelect={setBillableTarget}
        onOpenEnd={openEnd}
        onChanged={changed}
      />
    </>
  );
}
