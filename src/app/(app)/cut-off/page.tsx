import { ComingSoon } from "@/components/shell/coming-soon";
import { MODULES } from "@/modules/registry";

// Page provisoire : remplacée par l'implémentation du module « cutoff ».
const entry = MODULES.find((m) => m.key === "cutoff");

export const metadata = { title: entry?.title };

export default function Page() {
  return <ComingSoon title={entry?.title ?? ""} summary={entry?.summary ?? ""} />;
}
