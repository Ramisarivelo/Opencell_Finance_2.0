import { redirect } from "next/navigation";
import { HOME_HREF } from "@/modules/registry";

export default function Home() {
  // En développement local, le bypass d'authentification ouvre directement
  // le module de prédiction pour faciliter les essais. Il est impossible en
  // production, donc le login reste obligatoire sur les environnements déployés.
  const localPredictionEntry = process.env.NODE_ENV !== "production" && process.env.AUTH_DEV_BYPASS === "1";
  redirect(localPredictionEntry ? "/prediction" : HOME_HREF);
}
