import { Eye, ShieldAlert } from "lucide-react";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { signOut } from "@/auth";
import { AppSidebar } from "@/components/shell/app-sidebar";
import { Topbar } from "@/components/shell/topbar";
import { Button } from "@/components/ui/button";
import { hasRole } from "@/lib/core/roles";
import { getCurrentUser } from "@/lib/server/session";

async function signOutAction() {
  "use server";
  await signOut({ redirectTo: "/login" });
}

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const t = await getTranslations("access");
  const denied = user.role === null;
  return (
    <div className="flex min-h-dvh">
      <AppSidebar isAdmin={hasRole(user.role, "admin")} />
      <div className="flex min-w-0 flex-1 flex-col">
        <Topbar
          user={{ name: user.name, email: user.email }}
          isAdmin={hasRole(user.role, "admin")}
          signOutAction={signOutAction}
        />
        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-6 md:px-8 md:py-8">
          {denied ? (
            <section className="glass mx-auto mt-12 max-w-lg p-8 text-center">
              <ShieldAlert className="mx-auto size-8 text-warning" strokeWidth={1.8} aria-hidden />
              <h1 className="mt-3 font-heading text-xl font-bold text-ink">{t("denied.title")}</h1>
              <p className="mt-2 text-sm text-muted-foreground">{t("denied.body", { email: user.email })}</p>
              <form action={signOutAction} className="mt-5">
                <Button type="submit" variant="outline">
                  {t("denied.signOut")}
                </Button>
              </form>
            </section>
          ) : (
            <>
              {user.role === "viewer" && (
                <div className="mb-5 flex items-start gap-2 rounded-md bg-info-tint px-3 py-2 text-sm text-info">
                  <Eye className="mt-0.5 size-4 shrink-0" strokeWidth={1.8} aria-hidden />
                  {t("readOnly.banner")}
                </div>
              )}
              {children}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
