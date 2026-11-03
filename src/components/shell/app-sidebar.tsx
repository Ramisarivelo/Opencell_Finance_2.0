"use client";

import {
  CalendarCheck,
  ChartLine,
  ClockAlert,
  Database,
  type LucideIcon,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptText,
  ShieldCheck,
  Sparkles,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type ModuleEntry, sectionsFor } from "@/modules/registry";
import { AppTile } from "./app-tile";
import { BiosLogo } from "./bios-logo";

const ICONS: Record<ModuleEntry["icon"], LucideIcon> = {
  "chart-line": ChartLine,
  "receipt-text": ReceiptText,
  "calendar-check": CalendarCheck,
  "clock-alert": ClockAlert,
  sparkles: Sparkles,
  database: Database,
  users: Users,
  "shield-check": ShieldCheck,
};

const STORAGE_KEY = "opencell.sidebar.collapsed";

/** Barre latérale 240 px, repliable à 64 px. Élément actif : pastille encre, icône orange. */
export function AppSidebar({ isAdmin = false }: { isAdmin?: boolean }) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(STORAGE_KEY) === "1");
    } catch {
      // Stockage indisponible : barre dépliée.
    }
  }, []);

  function toggle() {
    setCollapsed((value) => {
      try {
        localStorage.setItem(STORAGE_KEY, value ? "0" : "1");
      } catch {
        // Préférence non mémorisée.
      }
      return !value;
    });
  }

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-sidebar-border bg-sidebar backdrop-blur-xl transition-[width] duration-200 md:flex",
        collapsed ? "w-16" : "w-60",
      )}
    >
      <div className={cn("flex h-14 items-center gap-2.5 px-3.5", collapsed && "justify-center px-0")}>
        <AppTile />
        {!collapsed && (
          <div className="min-w-0 leading-tight">
            <div className="truncate font-heading text-[15px] font-bold text-ink">Opencell</div>
            <div className="truncate text-xs text-muted-foreground">Finance</div>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-2" aria-label={t("nav.label")}>
        {sectionsFor(isAdmin).map((section) => (
          <div key={section.id} className="mb-4">
            {!collapsed && <div className="eyebrow mb-1.5 px-2.5">{t(`nav.sections.${section.id}`)}</div>}
            <ul className="space-y-0.5">
              {section.modules.map((module) => {
                const Icon = ICONS[module.icon];
                const active = pathname === module.href || pathname.startsWith(`${module.href}/`);
                const link = (
                  <Link
                    href={module.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "group flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[13.5px] transition-colors",
                      active
                        ? "bg-sidebar-primary font-semibold text-sidebar-primary-foreground"
                        : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-ink",
                      collapsed && "justify-center px-0",
                    )}
                  >
                    <Icon
                      className={cn(
                        "size-4 shrink-0",
                        active ? "text-brand" : "text-muted-foreground group-hover:text-ink",
                      )}
                      strokeWidth={1.8}
                    />
                    {!collapsed && (
                      <span className="min-w-0 flex-1 truncate">{t(`nav.modules.${module.key}.title`)}</span>
                    )}
                    {!collapsed && module.status === "soon" && (
                      <Badge variant="secondary" className="h-[18px] px-1.5 text-[10.5px]">
                        {t("nav.soon")}
                      </Badge>
                    )}
                  </Link>
                );
                return (
                  <li key={module.key}>
                    {collapsed ? (
                      <Tooltip>
                        <TooltipTrigger render={link} />
                        <TooltipContent side="right">{t(`nav.modules.${module.key}.title`)}</TooltipContent>
                      </Tooltip>
                    ) : (
                      link
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div
        className={cn(
          "flex border-t border-sidebar-border p-3",
          collapsed ? "flex-col items-center gap-2 px-0" : "items-end justify-between",
        )}
      >
        <BiosLogo compact={collapsed} />
        <button
          type="button"
          onClick={toggle}
          className={cn(
            "flex h-8 items-center gap-2 rounded-md text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-ink",
            collapsed ? "w-10 justify-center" : "px-2.5",
          )}
          aria-label={collapsed ? t("nav.expand") : t("nav.collapse")}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4" strokeWidth={1.8} />
          ) : (
            <>
              <PanelLeftClose className="size-4" strokeWidth={1.8} />
              <span>{t("nav.collapseShort")}</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
}
