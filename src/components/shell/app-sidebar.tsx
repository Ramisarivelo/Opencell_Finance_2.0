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
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type ModuleEntry, SECTIONS } from "@/modules/registry";
import { OpencellLogo, OpencellMark } from "./opencell-logo";

const ICONS: Record<ModuleEntry["icon"], LucideIcon> = {
  "chart-line": ChartLine,
  "receipt-text": ReceiptText,
  "calendar-check": CalendarCheck,
  "clock-alert": ClockAlert,
  sparkles: Sparkles,
  database: Database,
};

const STORAGE_KEY = "opencell.sidebar.collapsed";

/** Barre latérale 240 px, repliable à 64 px. Élément actif : pastille encre, icône orange. */
export function AppSidebar() {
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
        {collapsed ? (
          <OpencellMark />
        ) : (
          <div className="min-w-0 leading-tight">
            <OpencellLogo className="h-[18px]" />
            <div className="mt-1 truncate text-xs text-muted-foreground">Finance</div>
          </div>
        )}
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-2" aria-label="Modules">
        {SECTIONS.map((section) => (
          <div key={section.label} className="mb-4">
            {!collapsed && <div className="eyebrow mb-1.5 px-2.5">{section.label}</div>}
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
                    {!collapsed && <span className="min-w-0 flex-1 truncate">{module.title}</span>}
                    {!collapsed && module.status === "soon" && (
                      <Badge variant="secondary" className="h-[18px] px-1.5 text-[10.5px]">
                        Bientôt
                      </Badge>
                    )}
                  </Link>
                );
                return (
                  <li key={module.key}>
                    {collapsed ? (
                      <Tooltip>
                        <TooltipTrigger render={link} />
                        <TooltipContent side="right">{module.title}</TooltipContent>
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

      <div className={cn("border-t border-sidebar-border p-3", collapsed && "px-0")}>
        <button
          type="button"
          onClick={toggle}
          className={cn(
            "flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-ink",
            collapsed && "justify-center px-0",
          )}
          aria-label={collapsed ? "Déplier la barre latérale" : "Replier la barre latérale"}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4" strokeWidth={1.8} />
          ) : (
            <>
              <PanelLeftClose className="size-4" strokeWidth={1.8} />
              <span>Replier</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
}
