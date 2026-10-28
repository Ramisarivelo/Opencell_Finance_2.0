/** Regenerate the structural schemas consumed by the Python validator. */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { RequestShape, ResponseShape } from "../src/modules/payment-prediction/contracts";

for (const [name, schema] of [
  ["request", RequestShape],
  ["response", ResponseShape],
] as const) {
  const target = fileURLToPath(
    new URL(`../contracts/payment-prediction/${name}.schema.json`, import.meta.url),
  );
  writeFileSync(target, `${JSON.stringify(z.toJSONSchema(schema), null, 2)}\n`);
}
