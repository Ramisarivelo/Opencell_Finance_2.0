"use client";

import { ChevronRight, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { moduleForPath, sectionsFor } from "@/modules/registry";
import { AccountMenu } from "./account-menu";
import { AppTile } from "./app-tile";

/** Barre supérieure 56 px : fil d'Ariane à gauche, compte à droite. */
export function Topbar({
  user,
  isAdmin = false,
  signOutAction,
}: {
  user: { name: string; email: string };
  isAdmin?: boolean;
  signOutAction: () => Promise<void>;
}) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const current = moduleForPath(pathname);
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-sidebar-border bg-background/60 px-4 backdrop-blur-xl md:px-8">
      <Sheet>
        <SheetTrigger
          className="grid size-9 place-items-center rounded-md hover:bg-accent md:hidden"
          aria-label={t("nav.open")}
        >
          <Menu className="size-5" strokeWidth={1.8} />
        </SheetTrigger>
        <SheetContent side="left" className="w-72 p-4">
          <SheetTitle className="mb-4 flex items-center gap-2.5">
            <AppTile /> Opencell Finance
          </SheetTitle>
          <nav className="space-y-4">
            {sectionsFor(isAdmin).map((section) => (
              <div key={section.id}>
                <div className="eyebrow mb-1.5">{t(`nav.sections.${section.id}`)}</div>
                {section.modules.map((module) => (
                  <Link
                    key={module.key}
                    href={module.href}
                    className={cn(
                      "block rounded-md px-2.5 py-2 text-sm",
                      current?.key === module.key
                        ? "bg-ink font-semibold text-white dark:text-canvas"
                        : "hover:bg-accent",
                    )}
                  >
                    {t(`nav.modules.${module.key}.title`)}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
        </SheetContent>
      </Sheet>

      <nav aria-label={t("nav.breadcrumb")} className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <span className="hidden text-muted-foreground sm:inline">Opencell Finance</span>
        {current && (
          <>
            <ChevronRight className="hidden size-3.5 text-muted-foreground sm:inline" />
            <span className="text-muted-foreground">{t(`nav.sections.${current.section}`)}</span>
            <ChevronRight className="size-3.5 text-muted-foreground" />
            <span className="truncate font-medium text-ink">{t(`nav.modules.${current.key}.title`)}</span>
          </>
        )}
      </nav>

      <AccountMenu user={user} signOutAction={signOutAction} />
    </header>
  );
}
