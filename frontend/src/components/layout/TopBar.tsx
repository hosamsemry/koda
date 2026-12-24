import {
  Check,
  ChevronDown,
  Layers,
  Plus,
  Settings,
  Terminal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { HealthStatus, Workspace } from "../../types/workspace";

interface TopBarProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  health?: HealthStatus;
  healthError?: boolean;
  onSelectWorkspace: (id: string) => void;
  onCreateWorkspace: () => void;
  onEditWorkspace: (workspace: Workspace) => void;
}

export function TopBar({
  workspaces,
  activeWorkspace,
  health,
  healthError,
  onSelectWorkspace,
  onCreateWorkspace,
  onEditWorkspace,
}: TopBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const isHealthy = health?.status === "ok" && !healthError;

  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/90 px-3">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2 pr-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/30">
            <Terminal className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-slate-100">Getman</span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            LOCAL
          </span>
        </div>

        <div className="h-4 w-px bg-slate-800" />

        {/* Workspace Switcher */}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800/70"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
          >
            <Layers className="h-3.5 w-3.5 text-amber-400" />
            <span className="max-w-44 truncate">
              {activeWorkspace?.name ?? "Loading workspaces..."}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          {menuOpen && (
            <div className="absolute left-0 z-40 mt-1.5 w-64 rounded-xl border border-slate-800 bg-slate-900 p-1.5 shadow-2xl">
              <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                Local Workspaces
              </div>
              <div className="max-h-60 space-y-0.5 overflow-y-auto">
                {workspaces.map((ws) => {
                  const selected = ws.id === activeWorkspace?.id;
                  return (
                    <div
                      key={ws.id}
                      className={`group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs ${
                        selected
                          ? "bg-amber-500/15 text-amber-200"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectWorkspace(ws.id);
                          setMenuOpen(false);
                        }}
                        className="flex flex-1 items-center gap-2 truncate text-left"
                      >
                        <Check
                          className={`h-3.5 w-3.5 shrink-0 ${
                            selected ? "text-amber-400 opacity-100" : "opacity-0"
                          }`}
                        />
                        <span className="truncate font-medium">{ws.name}</span>
                        {ws.is_default && (
                          <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400">
                            default
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuOpen(false);
                          onEditWorkspace(ws);
                        }}
                        className="rounded p-1 text-slate-500 opacity-0 hover:bg-slate-700 hover:text-slate-200 group-hover:opacity-100"
                        title={`Edit ${ws.name}`}
                        aria-label={`Edit ${ws.name}`}
                      >
                        <Settings className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>

              <div className="mt-1.5 border-t border-slate-800 pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onCreateWorkspace();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-amber-400 hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Workspace
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Status Area */}
      <div className="flex items-center gap-2.5">
        <div
          className="hidden items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1 text-xs text-slate-400 sm:flex"
          title="Environment switching arrives in Phase 3"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
          No Environment
        </div>

        <div
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] ${
            isHealthy
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-300"
          }`}
          title={
            health
              ? `DB: ${health.checks.database.status} | Cache: ${health.checks.cache.status}`
              : "API unreachable"
          }
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isHealthy ? "bg-emerald-400" : "bg-rose-400"
            }`}
          />
          {isHealthy ? "API Online" : "API Offline"}
        </div>
      </div>
    </header>
  );
}
