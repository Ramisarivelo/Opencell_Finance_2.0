# CLAUDE.md — Opencell Finance

Application web interne Opencell (MRR, facturation prévisionnelle, cut-off, recouvrement).
Next.js 16 sur Vercel, base Neon Postgres. Interface **en français** (accents, casse de phrase).

L'ancienne application Python/Streamlit est archivée dans [legacy/](legacy/) : c'est la
**référence fonctionnelle** (règles métier, tests) pendant la recette. Ne pas la modifier.
[analyses/](analyses/) reste en Python (travaux Data Science, hors application).

Lire aussi [AGENTS.md](AGENTS.md) : la version de Next.js a des API différentes des versions
antérieures ; consulter `node_modules/next/dist/docs/` avant d'utiliser une API Next.

## Commandes

```bash
pnpm dev              # http://localhost:3000 (AUTH_DEV_BYPASS=1 dans .env.local : pas de connexion)
pnpm typecheck        # next typegen + tsc
pnpm lint             # Biome (pnpm format pour corriger)
pnpm test             # Vitest (PGlite en mémoire)
pnpm build
pnpm db:generate      # migrations SQL (intégrateur uniquement, voir plus bas)
```

## Architecture

```
src/
  app/(app)/<route>/      pages des modules (Server Components) — /mrr /facturation /cut-off /retards /clients /donnees
  app/(auth)/login        connexion Microsoft Entra ID (Auth.js v5, JWT)
  app/api/                routes API (traitements longs : maxDuration)
  components/ui/          primitives shadcn (Base UI) adaptées à la charte — ne pas réécrire
  components/shell/       cadre : barre latérale, barre supérieure, PageHeader, KpiCard
  components/shared/      composants partagés entre modules
  lib/core/               money (Decimal), dates (ISO sans fuseau), format (FR), text (norm)
  lib/contracts/          types d'échange entre modules (billing-source, fact-revenue)
  lib/db/                 Drizzle : getDb(), schema/<module>.ts, testing.ts (createTestDb)
  lib/excel/              exceljs : lecture/écriture de classeurs dans le navigateur
  lib/integrations/       microsoft (jetons), powerbi (DAX, Fact_Revenue), pennylane (client)
  lib/server/             env (configuration), session (getCurrentUser / requireUser)
  modules/<module>/       logique métier + composants d'un module
  modules/registry.ts     navigation (sections, titres, statut « Bientôt »)
```

## Règles

- **Montants** : `Decimal` via `@/lib/core/money` (`toDecimal`, `roundMoney` = demi loin de zéro,
  comme `ROUND_HALF_UP` Python). Jamais de `number` pour un calcul comptable. En base : `numeric`
  (lu en chaîne). En JSON/props : chaînes décimales.
- **Dates** : chaînes ISO `YYYY-MM-DD` / mois `YYYY-MM` (`@/lib/core/dates`). Pas de `Date` pour calculer.
- **Fichiers Excel importés : lus dans le navigateur** (`@/lib/excel/workbook`), car Vercel limite
  requêtes et réponses à 4,5 Mo. Le serveur ne reçoit que des données structurées. Les exports
  Excel sont générés dans le navigateur (exceljs) et téléchargés.
- **Sécurité** : chaque Server Action / route API commence par `await requireUser()`
  (`@/lib/server/session`). L'acteur des journaux est `user.email`. Exceptions : le GET de `/api/pennylane/invoices/sync` (tâche planifiée, jeton `CRON_SECRET`) et `/api/powerbi/data/*` (lu par Power BI, jeton porteur `POWERBI_EXPORT_TOKEN`, voir `docs/powerbi-https.md`). Les secrets restent côté
  serveur (`import "server-only"`). Pennylane : lecture seule + simulation par défaut ; ne jamais
  contourner `validatePennylaneConfig`.
- **Fonctions longues** (Pennylane N+1, Power BI) : traitement par lots bornés et reprise par
  curseur piloté par le client, `export const maxDuration` ≤ 300 sur les routes concernées.
- **Base de données** : `const db = await getDb()`. Un fichier de schéma par module
  (`src/lib/db/schema/<module>.ts`), déjà exporté par `schema/index.ts`. Sans `DATABASE_URL`, PGlite
  local (`.pglite/`) reçoit le schéma automatiquement. Les migrations `drizzle/` sont générées par
  l'intégrateur : ne pas lancer `db:generate` dans une branche de module.
- **Interface** : charte BIOS Glass Corporate. Utiliser `PageHeader` (un seul bouton principal
  orange, à droite), `KpiCard`, `Card` (verre dépoli), `Table`, `Badge` (variants `success`,
  `warning`, `info`, `danger`, `brand`, `ink`), `Dialog`, `Tabs`, `sonner` (`toast`). Chiffres en
  `className="figure"` (IBM Plex Mono), alignés à droite dans les tableaux, vide = « — ».
  Icônes Lucide (trait 1,8). Formats via `@/lib/core/format` (`frMoney`, `frDate`, `frMonth`…).
- **Tests** : Vitest à côté du code (`*.test.ts`). Porter en priorité les tests Python de
  `legacy/tests/` comme références (mêmes entrées, mêmes résultats attendus).
- **Style de code** : Biome (2 espaces, guillemets doubles, 110 colonnes). Commentaires en français,
  sobres, pour le « pourquoi ».

## Données externes

- `Fact_Revenue` (Power BI, réel = `Source` Pennylane ou Legacy) : instantané stocké en base
  (`loadFactRevenue(db)`, `FactRevenueLine`), actualisé depuis /donnees ou
  `<FactRevenueRefreshButton/>`. Sert au reclassement (Long code = code projet MRR), aux délais de
  paiement, aux mois réels du MRR et à la TVA du cut-off FAE. Le référentiel forecast Excel de
  l'ancienne application est **supprimé**.
- **Base clients** (module `/clients`, `src/modules/clients/`, voir `docs/base-clients.md`) : deux rôles distincts, comme dans
  Fact_Revenue : CLIENT FINAL (`End customer`, code court / trigramme) et CLIENT FACTURÉ (`Billable customer`, TVA, délai déclaré,
  Pennylane), reliés par la LIGNE de facturation (code long SU… / PS… × produit, périodicité, première facturation). Les codes
  désignent le client final de façon fiable (le nom est parfois mal saisi). Les factures Fact_Revenue priment ; la base renseigne
  les lignes sans facture. « Points à compléter » y écrit (plus dans `billing_completion`, lu en repli seulement). Rapprochement
  client ↔ MRR par code, puis par nom ou alias (`norm`) à la lecture : ne jamais réécrire une version MRR validée.
- Pennylane API v2 : `new PennylaneClient()` (`get`, `list` paginé avec curseur, `post`…).
- **Factures Pennylane dans Neon** (`pennylane_invoice`, lignes, clients ; voir `docs/pennylane-invoices.md`) :
  synchronisation incrémentale par tâche planifiée Vercel (`/api/pennylane/invoices/sync`, `CRON_SECRET`,
  autre exception à `requireUser()` pour le GET). Pour Power BI uniquement : aucun module ne les lit.
- Microsoft : `getAppToken` / `microsoftFetch` (client credentials), `executeDax`.
