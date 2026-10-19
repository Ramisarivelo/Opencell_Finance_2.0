import { signIn } from "@/auth";
import { OpencellLogo } from "@/components/shell/opencell-logo";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Connexion" };

function safeCallback(value: string | string[] | undefined): string {
  const target = Array.isArray(value) ? value[0] : value;
  return target?.startsWith("/") && !target.startsWith("//") ? target : "/";
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const callbackUrl = safeCallback(params.callbackUrl);
  const error = typeof params.error === "string" ? params.error : null;

  async function login() {
    "use server";
    await signIn("microsoft-entra-id", { redirectTo: callbackUrl });
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="glass w-full max-w-sm p-8">
        <div className="mb-8 flex items-center gap-3">
          <div>
            <OpencellLogo className="h-6" />
            <div className="mt-1.5 font-heading text-lg font-bold text-ink">Finance</div>
            <div className="text-[13px] text-muted-foreground">
              MRR · Facturation · Clôture · Recouvrement
            </div>
          </div>
        </div>
        <h1 className="font-heading text-2xl font-bold tracking-tight text-ink">
          Bonjour<span className="text-brand">.</span>
        </h1>
        <p className="mt-1.5 mb-6 text-sm text-muted-foreground">
          Connectez-vous avec votre compte Microsoft professionnel.
        </p>
        {error && (
          <p className="mb-4 rounded-md bg-danger-tint px-3 py-2 text-[13px] text-destructive">
            Connexion refusée ou interrompue. Réessayez ou contactez l'administrateur.
          </p>
        )}
        <form action={login}>
          <Button type="submit" size="lg" className="w-full">
            Se connecter avec Microsoft
          </Button>
        </form>
      </div>
    </main>
  );
}
