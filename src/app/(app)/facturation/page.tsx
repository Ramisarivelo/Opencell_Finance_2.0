import { ComingSoon } from "@/components/shell/coming-soon";
import { MODULES } from "@/modules/registry";

// Page provisoire : remplacée par l'implémentation du module « billing ».
const entry = MODULES.find((m) => m.key === "billing");

export const metadata = { title: entry?.title };

export default function Page() {
  return <ComingSoon title={entry?.title ?? ""} summary={entry?.summary ?? ""} />;
}
