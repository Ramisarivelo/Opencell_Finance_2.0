import { CutoffWorkspace } from "@/modules/cutoff/workspace";
export const maxDuration = 300;

import { MODULES } from "@/modules/registry";

const entry = MODULES.find((m) => m.key === "cutoff");

export const metadata = { title: entry?.title };

export default function Page() {
  return <CutoffWorkspace />;
}
