import { BillingWorkspace } from "@/modules/billing/workspace";
import { MODULES } from "@/modules/registry";

const entry = MODULES.find((m) => m.key === "billing");

export const metadata = { title: entry?.title };

export default function Page() {
  return <BillingWorkspace />;
}
