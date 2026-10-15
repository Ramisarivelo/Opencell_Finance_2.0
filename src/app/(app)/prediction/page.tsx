import { ComingSoon } from "@/components/shell/coming-soon";
import { MODULES } from "@/modules/registry";

const entry = MODULES.find((m) => m.key === "prediction");

export const metadata = { title: entry?.title };

export default function Page() {
  return <ComingSoon title={entry?.title ?? ""} summary={entry?.summary ?? ""} />;
}
