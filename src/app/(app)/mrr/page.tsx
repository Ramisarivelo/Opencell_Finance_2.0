import { MrrWorkspace } from "@/modules/mrr/workspace";
import { MODULES } from "@/modules/registry";

const entry = MODULES.find((m) => m.key === "mrr");

export const metadata = { title: entry?.title };

export default function Page() {
  return <MrrWorkspace />;
}
