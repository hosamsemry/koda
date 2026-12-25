import {
  Activity,
  BarChart3,
  BookOpen,
  Clock,
  FlaskConical,
  FolderKanban,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal,
} from "lucide-react";

import type { NavSection } from "../../types/workspace";

interface NavRailProps {
  activeSection: NavSection;
  sidebarCollapsed: boolean;
  unreadAlertsCount?: number;
  onSelectSection: (section: NavSection) => void;
  onToggleSidebar: () => void;
}

const NAV_ITEMS: { id: NavSection; label: string; icon: typeof FolderKanban }[] = [
  { id: "collections", label: "Collections", icon: FolderKanban },
  { id: "history", label: "History", icon: Clock },
  { id: "environments", label: "Environments", icon: SlidersHorizontal },
  { id: "tests", label: "Test Suites", icon: FlaskConical },
  { id: "monitors", label: "Monitors", icon: Activity },
  { id: "docs", label: "Docs", icon: BookOpen },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
];

export function NavRail({
  activeSection,
  sidebarCollapsed,
  unreadAlertsCount = 0,
  onSelectSection,
  onToggleSidebar,
}: NavRailProps) {
  return (
    <aside className="flex w-14 shrink-0 flex-col items-center justify-between border-r border-slate-800 bg-slate-900/70 py-2">
      <nav className="flex flex-col items-center gap-1" aria-label="Workspace sections">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeSection === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectSection(id)}
              title={label}
              aria-label={label}
              aria-current={active ? "page" : undefined}
              className={`group relative flex h-10 w-10 items-center justify-center rounded-lg transition-colors ${
                active
                  ? "bg-emerald-500/15 text-emerald-400"
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              {active && (
                <span className="absolute left-0 h-5 w-0.5 rounded-r bg-emerald-400" />
              )}
              <Icon className="h-4 w-4" />
              {id === "monitors" && unreadAlertsCount > 0 && (
                <span
                  className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-slate-900"
                  title={`${unreadAlertsCount} unread alert(s)`}
                />
              )}
            </button>
          );
        })}
      </nav>

      <button
        type="button"
        onClick={onToggleSidebar}
        title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-200"
      >
        {sidebarCollapsed ? (
          <PanelLeftOpen className="h-4 w-4" />
        ) : (
          <PanelLeftClose className="h-4 w-4" />
        )}
      </button>
    </aside>
  );
}
