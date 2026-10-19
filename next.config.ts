import path from "node:path";
import type { NextConfig } from "next";

// Équivalent du plugin `next-intl/plugin` (qui charge @swc/core pour une fonction d'extraction inutilisée) :
// seul l'alias vers la configuration de requête est nécessaire.
const INTL_CONFIG = "./src/i18n/request.ts";

const nextConfig: NextConfig = {
  webpack(config) {
    config.resolve.alias = { ...config.resolve.alias, "next-intl/config": path.resolve(INTL_CONFIG) };
    return config;
  },
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  // exceljs pulls Node built-ins when bundled server-side; keep it external.
  serverExternalPackages: ["exceljs", "@electric-sql/pglite", "drizzle-kit"],
  turbopack: {
    resolveAlias: { "next-intl/config": INTL_CONFIG },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
