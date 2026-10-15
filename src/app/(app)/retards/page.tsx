import { OverdueWorkspace } from "@/modules/overdue/workspace";
import { MODULES } from "@/modules/registry";

export const maxDuration = 300;
const entry = MODULES.find((m) => m.key === "overdue");

export const metadata = { title: entry?.title };

export default function Page() {
  return <OverdueWorkspace />;
}
