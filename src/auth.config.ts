// Configuration Auth.js compatible edge (pas d'adaptateur ni d'accès base) :
// utilisée par src/proxy.ts pour protéger chaque page.
import type { NextAuthConfig } from "next-auth";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";

const tenantId = process.env.AUTH_MICROSOFT_ENTRA_ID_TENANT_ID ?? process.env.TENANT_ID;

export const authConfig = {
  providers: [
    // Réutilise l'inscription d'application Entra de Power BI/Graph : seule une
    // URL de redirection web (…/api/auth/callback/microsoft-entra-id) est à ajouter.
    // L'émetteur mono-locataire limite la connexion aux comptes du tenant.
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID ?? process.env.CLIENT_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET ?? process.env.CLIENT_SECRET,
      issuer: tenantId ? `https://login.microsoftonline.com/${tenantId}/v2.0` : undefined,
      authorization: { params: { scope: "openid profile email User.Read" } },
      profile(profile) {
        return {
          id: profile.sub,
          name: profile.name,
          email: profile.email ?? profile.preferred_username,
          image: null,
        };
      },
    }),
  ],
  session: { strategy: "jwt", maxAge: 12 * 60 * 60 },
  pages: { signIn: "/login" },
  trustHost: true,
  callbacks: {
    signIn({ profile }) {
      // Aucun repli sur un annuaire commun si la configuration du tenant manque.
      return Boolean(tenantId && profile?.tid === tenantId);
    },
    authorized({ auth }) {
      return !!auth?.user;
    },
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
} satisfies NextAuthConfig;
