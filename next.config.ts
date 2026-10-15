import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: { serverActions: { bodySizeLimit: "4mb" } },
  // exceljs pulls Node built-ins when bundled server-side; keep it external.
  serverExternalPackages: ["exceljs", "@electric-sql/pglite", "drizzle-kit"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
