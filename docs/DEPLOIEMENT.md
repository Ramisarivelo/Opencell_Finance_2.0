# Déploiement — Opencell Finance

## Décisions retenues

Next.js 16 / React 19 / TypeScript / Tailwind 4 / Drizzle / Neon. Hébergement dans l’équipe Vercel Pro **Bios-Expertise**, région `fra1`. Base neuve, sans reprise de données. Le Python reste archivé dans `legacy/` pour la recette. Les utilisateurs autorisés par l’application Entra disposent tous des droits de consultation, modification et validation ; aucun rôle applicatif supplémentaire.

La fusion et le déploiement de production interviennent **après validation de la PR**. Les secrets sont renseignés manuellement dans Vercel.

## Préparation Vercel / Neon / Entra

1. Dans l’équipe Bios-Expertise, importer le dépôt `Bios-Expertise/Opencell_Finance`, racine du dépôt, framework Next.js, Node.js 22. Ne pas lancer la production avant validation de la PR.
2. Connecter une nouvelle base Neon depuis Vercel Marketplace. Vérifier `DATABASE_URL` ; fournir également `DATABASE_URL_UNPOOLED` si disponible. **Une seule branche Neon** (production) pour limiter le coût : la base est reliée par `DATABASE_URL` saisie à la main (pas d'intégration Storage dans Vercel). Si des branches apparaissent quand même, chercher leur origine dans la console Neon → Integrations (application GitHub « branch par PR » ou intégration Vercel côté Neon) et la désactiver. Les prévisualisations utilisent alors la base de production et `scripts/migrate.mjs` n'y applique aucune migration (`VERCEL_ENV=preview`) ; les migrations ne s'exécutent qu'au déploiement de production. Une PR qui modifie le schéma ne peut donc pas être testée en prévisualisation : la tester en local (PGlite) ou sur une branche Neon temporaire, supprimée ensuite. Supprimer les branches Neon existantes (console Neon → Branches) sauf la branche par défaut.
3. Renseigner les variables de `.env.example` : `AUTH_SECRET`, `TENANT_ID`, `CLIENT_ID`, `CLIENT_SECRET`, identifiants Power BI et Pennylane, URL du classeur SharePoint. Ne jamais définir `AUTH_DEV_BYPASS` sur Vercel. Aucun secret ne doit être commité.
4. Conserver `PENNYLANE_READ_ONLY=true`, `PENNYLANE_DRY_RUN=true`, `PENNYLANE_ALLOW_PRODUCTION_WRITES=false`. Tant que ces garde-fous sont actifs, « Publier » une écriture PCA / FAE du cut-off n’envoie rien : il affiche la charge utile exacte et journalise une simulation.
5. Ajouter à l’application Entra existante l’URI Web `https://<domaine>/api/auth/callback/microsoft-entra-id`. Vérifier l’affectation des utilisateurs autorisés dans l’application d’entreprise et les droits applicatifs existants pour Power BI et le classeur SharePoint. Une connexion SSO réussie ne prouve pas à elle seule l’accès des clients applicatifs à ces sources.
6. Vérifier le domaine de production et l’équipe avant de fusionner. Le fichier `vercel.json` applique les migrations puis construit Next.js. L’absence de connexion Neon interrompt le build sur Vercel.

## Contrôles avant fusion

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Le workflow GitHub `Validate migration` exécute ces contrôles sans secrets métier. Les tests PostgreSQL utilisent PGlite en mémoire ; un test applique deux fois les migrations versionnées sur une base vide. Ils ne remplacent pas la recette des connecteurs sur le tenant réel.

## Recette après configuration

1. Vérifier que les pages et actions refusent une session non authentifiée, puis ouvrir une session Entra autorisée.
2. Dans Sources de données, vérifier les connexions et actualiser Fact_Revenue. La base démarre vide : cette actualisation est nécessaire avant de créer le premier MRR.
3. Initialiser un MRR, puis importer un classeur v6 et un Input 3.0 représentatifs. Vérifier mois réels verrouillés, scénarios BC/SF et personnalisé, trois points d’édition, PS, validation, copie de version après modification et journal utilisateur.
4. Comparer les exports Excel avec le Python sur les mêmes données. L’export MRR reconstruit un classeur standard avec formules de pont G:P et résultats mis en cache ; il ne conserve pas les macros, feuilles libres ou formules personnalisées d’un fichier source arbitraire. Une formule importée sans résultat en cache nécessite une sauvegarde préalable depuis Excel.
5. Générer la base de facturation avec un fichier MRR puis avec une version validée. Contrôler les rapprochements par code et client/sous-catégorie, les nouveaux projets et la réutilisation des compléments.
6. Tester PCA, FAE et AAE : saisie, TVA, contrôles bloquants, équilibre débit/crédit, export. Tester l’extraction PCA depuis les factures clients Pennylane (barre de progression, reprise), le contrôle bloquant d’une écriture déjà présente, la génération de l’écriture (aperçu de la charge utile) et la validation de la FAE vers la table `fae_accrual` (voir `docs/cutoff-pca-fae.md`).
7. Tester les factures en retard : la première ouverture lance la synchronisation complète avec Pennylane (lecture seule), puis « Actualiser » ne lit que les modifications depuis le dernier filigrane. Vérifier les filtres `deadline`, `updated_at` et `status` de `/customer_invoices` sur le tenant réel (en cas de refus du filtre `status`, la lecture se poursuit sans lui). Valider quelques dates, contrôler la table `overdue_payment_date` dans Neon, puis ajouter cette table à Power BI selon `docs/retards-powerbi.md`. Il n’y a plus de publication SharePoint ni d’actualisation Power BI pilotée par l’application.

## Limites à contrôler avec les fichiers réels

Les fichiers Excel sont traités dans le navigateur ; seules les données structurées sont envoyées aux actions. La limite des requêtes est de 4 Mio (une marge est requise pour l’enveloppe HTTP). Les très gros MRR et brouillons nécessitent une adaptation par lots si leurs données structurées approchent cette limite. Les extractions Pennylane sont déjà découpées en appels bornés et enregistrées en base. Les exports et tableaux complets restent sensibles au volume côté navigateur.

La classification des réels repose sur les catégories Licensing/récurrent et Services/Professional Services. Le MRR réel et prévisionnel est la somme de la colonne MRR de Fact_Revenue par Period (aucune répartition de montant) ; les lignes sans code ou sans MRR sont signalées dans le rapport d’initialisation. `docs/fact-revenue-mrr-diagnostic.md` et l’export Excel de Fact_Revenue (Sources de données) permettent de comparer avec Power BI. Valider ces conventions avec Fact_Revenue réel avant usage financier.

## Retour arrière

Vercel permet de revenir au déploiement précédent. Cette opération ne revient pas en arrière sur la base. Avant toute migration ultérieure destructive, préparer une branche ou sauvegarde Neon et vérifier la compatibilité du code précédent. La migration initiale crée seulement les tables d’une base neuve.
