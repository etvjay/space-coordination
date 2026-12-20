"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** Member-view tabs with the selection underline (accent) on the current route. */
export function GoalTabs({ goalId }: { goalId: string }) {
  const pathname = usePathname();
  const tabs = [
    { href: `/goals/${goalId}`, label: "Goal" },
    { href: `/goals/${goalId}/space-view`, label: "Space View" },
    { href: `/goals/${goalId}/performance`, label: "Performance" },
    { href: `/goals/${goalId}/events`, label: "Events" },
  ];
  return (
    <nav className="tabs" aria-label="Goal Space sections">
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          className={`tab${pathname === tab.href ? " on" : ""}`}
          aria-current={pathname === tab.href ? "page" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
