"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Done = {
  rowCount?: number;
  warnings?: string[];
  sanity?: string[];
  hasMrrColumn?: boolean;
};

/** Lit le flux NDJSON de l'extraction : progression puis résultat final (ou erreur). */
async function readExtraction(
  response: Response,
  onProgress: (text: string) => void,
): Promise<Done & { error?: string }> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("ndjson") || !response.body) {
    const body = (await response.json().catch(() => ({}))) as Done & { error?: string };
    return response.ok ? body : { error: body.error ?? "Actualisation Fact_Revenue impossible." };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: (Done & { error?: string }) | null = null;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const message = JSON.parse(line) as {
      type: string;
      done?: number;
      total?: number;
      label?: string;
    } & Done & {
        error?: string;
      };
    if (message.type === "progress") {
      onProgress(`${message.done}/${message.total} · ${message.label}`);
    } else if (message.type === "done") result = message;
    else if (message.type === "error") result = { error: message.error };
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) handle(line);
  }
  handle(buffer);
  return (
    result ?? { error: "Extraction interrompue avant la fin (délai dépassé ?). Relancer l'actualisation." }
  );
}

/** Actualise l'instantané Fact_Revenue puis recharge les données serveur de la page. */
export function FactRevenueRefreshButton({
  variant = "secondary",
  onRefreshed,
}: {
  variant?: "default" | "secondary" | "outline";
  onRefreshed?: () => void;
}) {
  const t = useTranslations("shell");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [progress, setProgress] = useState("");
  return (
    <Button
      variant={variant}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          setProgress("");
          let body: Done & { error?: string };
          try {
            const response = await fetch("/api/fact-revenue", { method: "POST" });
            body = await readExtraction(response, setProgress);
          } catch (error) {
            body = { error: (error as Error).message };
          }
          setProgress("");
          if (body.error) {
            toast.error(body.error);
            return;
          }
          toast.success(t("refresh.success", { count: body.rowCount ?? 0 }));
          for (const notice of [...(body.sanity ?? []), ...(body.warnings ?? [])]) {
            toast.warning(notice, { duration: 15000 });
          }
          onRefreshed?.();
          router.refresh();
        })
      }
    >
      <RefreshCw className={pending ? "animate-spin" : undefined} />
      {pending ? `${t("refresh.pending")}${progress ? ` ${progress}` : ""}` : t("refresh.label")}
    </Button>
  );
}
