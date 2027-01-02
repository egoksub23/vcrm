"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

import { isChildActive } from "@/components/layout/nav-children";
import { bottomNavItems, type NavChild } from "@/components/layout/nav-items";
import { useAuth } from "@/hooks/use-auth";
import { filterByCapability } from "@/lib/auth/page-access";
import { cn } from "@/lib/utils";

const PAGES = bottomNavItems.find((i) => i.href === "/incidents")?.children ?? [];

/**
 * The Incidents section's own column, beside the page (the same place Sembang keeps its channels). A column from `lg` up; a sideways-scrolling strip on
 * narrower screens. Which pages are listed follows the person's permissions.
 */
export function IncidentsNav() {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const { capabilities, capabilitiesLoading } = useAuth();
  const activeRef = useRef<HTMLAnchorElement>(null);
  const items = capabilitiesLoading ? [] : filterByCapability(PAGES, (cap) => capabilities.has(cap));
  const main = items.filter((c) => !c.setup);
  const setup = items.filter((c) => c.setup);

  // On a narrow screen the strip scrolls sideways: keep the current page in view.
  useEffect(() => {
    if (window.matchMedia("(min-width: 1024px)").matches) return;
    activeRef.current?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [pathname, capabilitiesLoading]);

  const row = (c: NavChild) => {
    const active = isChildActive(c, pathname, items);
    return (
      <li key={c.href} className="shrink-0">
        <Link
          ref={active ? activeRef : undefined}
          href={c.href}
          aria-current={active ? "page" : undefined}
          className={cn(
            "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors",
            active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <c.icon className="size-4 shrink-0" />
          <span className="lg:truncate">{t(c.labelKey)}</span>
        </Link>
      </li>
    );
  };

  return (
    <nav
      aria-label={t("incidents")}
      className="flex shrink-0 overflow-x-auto border-b border-border bg-card [scrollbar-width:none] lg:w-56 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:border-r lg:border-b-0 print:hidden [&::-webkit-scrollbar]:hidden"
    >
      <h2 className="hidden shrink-0 border-b border-border px-4 py-3 text-sm font-semibold text-foreground lg:block">{t("incidents")}</h2>
      <ul className="flex shrink-0 gap-1 p-2 lg:flex-col lg:gap-0.5">{main.map(row)}</ul>
      {setup.length > 0 ? (
        <>
          <p className="hidden shrink-0 px-5 pt-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase lg:block">{t("incidentsSetup")}</p>
          <ul className="flex shrink-0 gap-1 py-2 pr-2 lg:flex-col lg:gap-0.5 lg:pl-2">{setup.map(row)}</ul>
        </>
      ) : null}
    </nav>
  );
}
