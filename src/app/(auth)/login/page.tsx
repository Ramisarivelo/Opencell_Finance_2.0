import { getLocale, getTranslations } from "next-intl/server";
import { signIn } from "@/auth";
import { AppTile } from "@/components/shell/app-tile";
import { Button } from "@/components/ui/button";
import { setLocale } from "@/i18n/actions";

export async function generateMetadata() {
  const t = await getTranslations("shell");
  return { title: t("login.metaTitle") };
}

function safeCallback(value: string | string[] | undefined): string {
  const target = Array.isArray(value) ? value[0] : value;
  return target?.startsWith("/") && !target.startsWith("//") ? target : "/";
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const t = await getTranslations("shell");
  const locale = await getLocale();
  const callbackUrl = safeCallback(params.callbackUrl);
  const error = typeof params.error === "string" ? params.error : null;

  async function login() {
    "use server";
    await signIn("microsoft-entra-id", { redirectTo: callbackUrl });
  }

  async function switchLanguage(formData: FormData) {
    "use server";
    await setLocale(String(formData.get("locale")));
  }

  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="glass w-full max-w-sm p-8">
        <div className="mb-8 flex items-center gap-3">
          <AppTile className="size-11" />
          <div>
            <div className="font-heading text-lg font-bold text-ink">Opencell Finance</div>
            <div className="text-[13px] text-muted-foreground">{t("login.tagline")}</div>
          </div>
        </div>
        <h1 className="font-heading text-2xl font-bold tracking-tight text-ink">
          {t("login.greeting")}
          <span className="text-brand">.</span>
        </h1>
        <p className="mt-1.5 mb-6 text-sm text-muted-foreground">{t("login.intro")}</p>
        {error && (
          <p className="mb-4 rounded-md bg-danger-tint px-3 py-2 text-[13px] text-destructive">
            {t("login.error")}
          </p>
        )}
        <form action={login}>
          <Button type="submit" size="lg" className="w-full">
            {t("login.signIn")}
          </Button>
        </form>
        <form action={switchLanguage} className="mt-5 flex justify-center gap-1 text-xs">
          {(["en", "fr"] as const).map((code) => (
            <button
              key={code}
              type="submit"
              name="locale"
              value={code}
              aria-current={locale === code}
              className={
                locale === code
                  ? "rounded-md bg-accent px-2 py-1 font-semibold text-ink"
                  : "rounded-md px-2 py-1 text-muted-foreground hover:bg-accent"
              }
            >
              {code === "en" ? "English" : "Français"}
            </button>
          ))}
        </form>
      </div>
    </main>
  );
}
