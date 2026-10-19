"use client";

import { ChevronRight, Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { moduleForPath, SECTIONS } from "@/modules/registry";
import { AccountMenu } from "./account-menu";
import { OpencellLogo } from "./opencell-logo";

/** Barre supérieure 56 px : fil d'Ariane à gauche, compte à droite. */
export function Topbar({
  user,
  signOutAction,
}: {
  user: { name: string; email: string };
  signOutAction: () => Promise<void>;
}) {
  const pathname = usePathname();
  const current = moduleForPath(pathname);
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-sidebar-border bg-background/60 px-4 backdrop-blur-xl md:px-8">
      <Sheet>
        <SheetTrigger
          className="grid size-9 place-items-center rounded-md hover:bg-accent md:hidden"
          aria-label="Ouvrir la navigation"
        >
          <Menu className="size-5" strokeWidth={1.8} />
        </SheetTrigger>
        <SheetContent side="left" className="w-72 p-4">
          <SheetTitle className="mb-4 flex items-center gap-2.5">
            <OpencellLogo className="h-[18px]" />
            <span className="font-heading text-sm font-semibold">Finance</span>
          </SheetTitle>
          <nav className="space-y-4">
            {SECTIONS.map((section) => (
              <div key={section.label}>
                <div className="eyebrow mb-1.5">{section.label}</div>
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
                    {module.title}
                  </Link>
                ))}
              </div>
            ))}
          </nav>
        </SheetContent>
      </Sheet>

      <nav aria-label="Fil d'Ariane" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        <span className="hidden text-muted-foreground sm:inline">Opencell Finance</span>
        {current && (
          <>
            <ChevronRight className="hidden size-3.5 text-muted-foreground sm:inline" />
            <span className="text-muted-foreground">{current.section}</span>
            <ChevronRight className="size-3.5 text-muted-foreground" />
            <span className="truncate font-medium text-ink">{current.title}</span>
          </>
        )}
      </nav>

      <AccountMenu user={user} signOutAction={signOutAction} />
    </header>
  );
}
