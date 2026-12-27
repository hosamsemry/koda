import {
  Activity,
  BarChart3,
  BookOpen,
  Check,
  Columns2,
  FlaskConical,
  FolderKanban,
  History,
  Layers,
  Moon,
  PanelLeft,
  Plus,
  Search,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { methodTextClass } from "../../lib/format";
import type { CollectionTreeNode, Environment, FolderTreeNode } from "../../types/collections";
import type { HttpMethod } from "../../types/execution";
import type { NavSection, Workspace } from "../../types/workspace";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  collections: CollectionTreeNode[];
  environments: Environment[];
  activeEnvironment: Environment | null;
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  theme: "dark" | "light";
  onOpenRequest: (requestId: string) => void;
  onSelectEnvironment: (environmentId: string | null) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onCreateTab: () => void;
  onToggleTheme: () => void;
  onToggleSplit: () => void;
  onToggleSidebar: () => void;
  onNavigateSection: (section: NavSection) => void;
}

interface PaletteItem {
  id: string;
  group: "Requests" | "Environments" | "Workspaces" | "Actions";
  title: string;
  subtitle?: string;
  keywords: string;
  method?: HttpMethod;
  active?: boolean;
  icon?: ReactNode;
  onSelect: () => void;
}

function flattenFolderRequests(
  folder: FolderTreeNode,
  prefix: string,
  out: { id: string; name: string; method: HttpMethod; url: string; path: string }[]
) {
  const path = `${prefix} / ${folder.name}`;
  for (const req of folder.requests || []) {
    out.push({ id: req.id, name: req.name, method: req.method, url: req.url, path });
  }
  for (const sub of folder.subfolders || []) {
    flattenFolderRequests(sub, path, out);
  }
}

export function CommandPalette({
  open,
  onClose,
  collections,
  environments,
  activeEnvironment,
  workspaces,
  activeWorkspace,
  theme,
  onOpenRequest,
  onSelectEnvironment,
  onSelectWorkspace,
  onCreateTab,
  onToggleTheme,
  onToggleSplit,
  onToggleSidebar,
  onNavigateSection,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];

    // 1. Saved requests across all collections & nested folders
    const flatRequests: { id: string; name: string; method: HttpMethod; url: string; path: string }[] = [];
    for (const col of collections) {
      for (const req of col.requests || []) {
        flatRequests.push({
          id: req.id,
          name: req.name,
          method: req.method,
          url: req.url,
          path: col.name,
        });
      }
      for (const folder of col.folders || []) {
        flattenFolderRequests(folder, col.name, flatRequests);
      }
    }

    for (const req of flatRequests) {
      items.push({
        id: `req-${req.id}`,
        group: "Requests",
        title: req.name,
        subtitle: `${req.path} · ${req.url}`,
        keywords: `${req.method} ${req.name} ${req.path} ${req.url}`.toLowerCase(),
        method: req.method,
        onSelect: () => {
          onOpenRequest(req.id);
          onClose();
        },
      });
    }

    // 2. Environments
    items.push({
      id: "env-none",
      group: "Environments",
      title: "No Environment",
      subtitle: "Use only global & collection variables",
      keywords: "environment none clear disable".toLowerCase(),
      active: !activeEnvironment,
      icon: <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />,
      onSelect: () => {
        onSelectEnvironment(null);
        onClose();
      },
    });
    for (const env of environments) {
      items.push({
        id: `env-${env.id}`,
        group: "Environments",
        title: env.name,
        subtitle: `${env.variables.length} variables`,
        keywords: `environment env ${env.name} ${env.description || ""}`.toLowerCase(),
        active: env.id === activeEnvironment?.id,
        icon: <SlidersHorizontal className="h-3.5 w-3.5 text-emerald-400" />,
        onSelect: () => {
          onSelectEnvironment(env.id);
          onClose();
        },
      });
    }

    // 3. Workspaces
    for (const ws of workspaces) {
      items.push({
        id: `ws-${ws.id}`,
        group: "Workspaces",
        title: ws.name,
        subtitle: ws.is_default ? "Default workspace" : ws.description || "Local workspace",
        keywords: `workspace ws ${ws.name} ${ws.description || ""}`.toLowerCase(),
        active: ws.id === activeWorkspace?.id,
        icon: <Layers className="h-3.5 w-3.5 text-emerald-400" />,
        onSelect: () => {
          onSelectWorkspace(ws.id);
          onClose();
        },
      });
    }

    // 4. Quick Actions & Navigation
    const actions: Omit<PaletteItem, "group">[] = [
      {
        id: "act-new-tab",
        title: "New Request Tab",
        subtitle: "Open a blank request tab (Ctrl+Alt+T)",
        keywords: "new request tab create blank",
        icon: <Plus className="h-3.5 w-3.5 text-emerald-400" />,
        onSelect: () => {
          onCreateTab();
          onClose();
        },
      },
      {
        id: "act-theme",
        title: theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode",
        subtitle: "Toggle color theme",
        keywords: "theme dark light mode appearance",
        icon:
          theme === "dark" ? (
            <Sun className="h-3.5 w-3.5 text-amber-400" />
          ) : (
            <Moon className="h-3.5 w-3.5 text-sky-400" />
          ),
        onSelect: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: "act-split",
        title: "Toggle Split Layout",
        subtitle: "Switch between vertical and horizontal request/response split",
        keywords: "split layout horizontal vertical panes",
        icon: <Columns2 className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onToggleSplit();
          onClose();
        },
      },
      {
        id: "act-sidebar",
        title: "Toggle Sidebar",
        subtitle: "Collapse or expand the left panel (Ctrl+B)",
        keywords: "sidebar panel toggle collapse hide show",
        icon: <PanelLeft className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onToggleSidebar();
          onClose();
        },
      },
      {
        id: "nav-collections",
        title: "Go to Collections",
        keywords: "collections sidebar requests folders",
        icon: <FolderKanban className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("collections");
          onClose();
        },
      },
      {
        id: "nav-history",
        title: "Go to History",
        keywords: "history past requests logs",
        icon: <History className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("history");
          onClose();
        },
      },
      {
        id: "nav-environments",
        title: "Go to Environments & Variables",
        keywords: "environments variables secrets global",
        icon: <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("environments");
          onClose();
        },
      },
      {
        id: "nav-tests",
        title: "Go to Test Suites",
        keywords: "test suites assertions automated runner",
        icon: <FlaskConical className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("tests");
          onClose();
        },
      },
      {
        id: "nav-monitors",
        title: "Go to Monitors",
        keywords: "monitors uptime alerts health",
        icon: <Activity className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("monitors");
          onClose();
        },
      },
      {
        id: "nav-docs",
        title: "Go to API Docs",
        keywords: "docs documentation openapi swagger",
        icon: <BookOpen className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("docs");
          onClose();
        },
      },
      {
        id: "nav-analytics",
        title: "Go to Analytics",
        keywords: "analytics metrics charts latency",
        icon: <BarChart3 className="h-3.5 w-3.5 text-slate-400" />,
        onSelect: () => {
          onNavigateSection("analytics");
          onClose();
        },
      },
    ];

    for (const act of actions) {
      items.push({ ...act, group: "Actions" });
    }

    return items;
  }, [
    collections,
    environments,
    activeEnvironment,
    workspaces,
    activeWorkspace,
    theme,
    onOpenRequest,
    onSelectEnvironment,
    onSelectWorkspace,
    onCreateTab,
    onToggleTheme,
    onToggleSplit,
    onToggleSidebar,
    onNavigateSection,
    onClose,
  ]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return allItems.slice(0, 30);
    return allItems
      .filter((item) => terms.every((t) => item.keywords.includes(t) || item.title.toLowerCase().includes(t)))
      .slice(0, 30);
  }, [allItems, query]);

  const clampedIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/75 px-4 pt-[12vh] backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIndex((prev) => (filtered.length ? (prev + 1) % filtered.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIndex((prev) =>
                  filtered.length ? (prev - 1 + filtered.length) % filtered.length : 0
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                filtered[clampedIndex]?.onSelect();
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Jump to request, environment, workspace, or action…"
            aria-label="Search commands and requests"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          <kbd className="rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No matching requests, environments, or actions.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const showGroupHeader = idx === 0 || filtered[idx - 1].group !== item.group;
              const isSelected = idx === clampedIndex;
              return (
                <div key={item.id}>
                  {showGroupHeader && (
                    <div className="px-2.5 pb-1 pt-2 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={item.onSelect}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      isSelected
                        ? "bg-emerald-500/15 text-emerald-100"
                        : "text-slate-200 hover:bg-slate-800/70"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {item.method ? (
                        <span
                          className={`w-11 shrink-0 font-mono text-[10px] font-bold ${methodTextClass(
                            item.method
                          )}`}
                        >
                          {item.method}
                        </span>
                      ) : (
                        <span className="flex w-5 shrink-0 items-center justify-center">
                          {item.icon}
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-medium">{item.title}</div>
                        {item.subtitle && (
                          <div className="truncate font-mono text-[10px] text-slate-400">
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                    {item.active && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 bg-slate-950/60 px-3 py-1.5 text-[10px] text-slate-500">
          <span>↑↓ Navigate · Enter Select</span>
          <span>Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
