"use client";
import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type Stat = {
  label: ReactNode;
  value: ReactNode;
  context?: ReactNode;
  tone?: "neutral" | "negative" | "brand";
};

/** Chiffres clés en bandeau, séparés par des filets : pas de cartes dans la carte. */
export function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <div className="grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
      {stats.map((stat, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: bandeau fixe, ordre stable.
        <div key={index} className="min-w-0 px-5 py-4">
          <div className="truncate text-[12.5px] text-muted-foreground">{stat.label}</div>
          <div
            className={cn(
              "figure mt-1 truncate text-2xl font-semibold tracking-tight",
              stat.tone === "negative"
                ? "text-destructive"
                : stat.tone === "brand"
                  ? "text-brand-text"
                  : "text-ink",
            )}
          >
            {stat.value}
          </div>
          {stat.context && <div className="mt-1 truncate text-xs text-muted-foreground">{stat.context}</div>}
        </div>
      ))}
    </div>
  );
}

/**
 * Les panneaux existants (écriture Pennylane, Power BI, extraction) sont des cartes : dans un onglet,
 * on leur retire le verre pour ne pas empiler une carte dans une carte.
 */
const FLAT =
  "[&>[data-slot=card]]:border-0 [&>[data-slot=card]]:bg-none [&>[data-slot=card]]:bg-transparent [&>[data-slot=card]]:py-0 [&>[data-slot=card]]:shadow-none [&>[data-slot=card]]:backdrop-blur-none [&>[data-slot=card]>[data-slot=card-content]]:px-0 [&>[data-slot=card]>[data-slot=card-header]]:px-0";

export type WorkflowTab = { id: string; label: ReactNode; content: ReactNode };

/**
 * Suite du travail sur la clôture (publication, Power BI, aperçu, sources) en onglets : un seul
 * panneau monté à la fois, donc les appels Pennylane ne partent qu'à l'ouverture de l'onglet.
 */
export function WorkflowCard({
  title,
  tabs,
  defaultTab,
}: {
  title: ReactNode;
  tabs: WorkflowTab[];
  /** Onglet ouvert au montage (le premier par défaut) ; en changer rouvre le bloc sur cet onglet. */
  defaultTab?: string;
}) {
  const initial = defaultTab ?? tabs[0]?.id;
  return (
    <Card size="sm" className="gap-0 py-0">
      <Tabs key={initial} defaultValue={initial}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-5 pt-3">
          <span className="pb-2.5 text-sm font-semibold text-ink">{title}</span>
          <TabsList variant="line" className="h-9">
            {tabs.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="px-2.5">
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {tabs.map((tab) => (
          <TabsContent key={tab.id} value={tab.id} className={cn("p-5", FLAT)}>
            {tab.content}
          </TabsContent>
        ))}
      </Tabs>
    </Card>
  );
}

/** État vide d'un bloc : icône, phrase, actions. */
export function EmptyState({
  icon,
  title,
  body,
  children,
}: {
  icon: ReactNode;
  title: ReactNode;
  body: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 border-t border-border px-6 py-12 text-center">
      <div className="flex size-11 items-center justify-center rounded-full bg-brand-tint text-brand-text">
        {icon}
      </div>
      <div className="font-semibold text-ink">{title}</div>
      <p className="max-w-xl text-sm text-muted-foreground">{body}</p>
      {children && <div className="mt-1 flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}
