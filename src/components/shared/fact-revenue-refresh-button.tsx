"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/core/format";

/** Actualise l'instantané Fact_Revenue puis recharge les données serveur de la page. */
export function FactRevenueRefreshButton({
  variant = "secondary",
  onRefreshed,
}: {
  variant?: "default" | "secondary" | "outline";
  onRefreshed?: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={variant}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const response = await fetch("/api/fact-revenue", { method: "POST" });
          const body = (await response.json().catch(() => ({}))) as {
            error?: string;
            rowCount?: number;
          };
          if (!response.ok) {
            toast.error(body.error ?? "Actualisation Fact_Revenue impossible.");
            return;
          }
          toast.success(`Factures actualisées : ${plural(body.rowCount ?? 0, "ligne")}.`);
          onRefreshed?.();
          router.refresh();
        })
      }
    >
      <RefreshCw className={pending ? "animate-spin" : undefined} />
      {pending ? "Actualisation…" : "Actualiser les factures"}
    </Button>
  );
}
