"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireUser } from "@/lib/server/session";
import { setForecastSources } from "./settings";

/**
 * Enregistre les sources de prévision Fact_Revenue retenues pour le MRR (cases cochées ; aucune case =
 * toutes les sources non réelles). Garde-fou contre le double compte entre Source / TransType.
 */
export async function saveForecastSources(formData: FormData) {
  const user = await requireUser();
  const sources = z
    .array(z.string().trim().min(1).max(200))
    .max(100)
    .parse(formData.getAll("source").map(String));
  await setForecastSources(await getDb(), sources.length ? sources : null, user.email);
  revalidatePath("/donnees");
}
