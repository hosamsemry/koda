import {
  Check,
  ChevronDown,
  Layers,
  Moon,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useAppStore } from "../../store/useAppStore";
import type { Environment } from "../../types/collections";
import type { HealthStatus, Workspace } from "../../types/workspace";
import { KodaLogo } from "../common/KodaLogo";

interface TopBarProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  environments: Environment[];
  activeEnvironment: Environment | null;
  health?: HealthStatus;
  healthError?: boolean;
  onSelectWorkspace: (id: string) => void;
  onCreateWorkspace: () => void;
  onEditWorkspace: (workspace: Workspace) => void;
  onSelectEnvironment: (environmentId: string | null) => void;
  onManageEnvironments: () => void;
  onOpenCommandPalette?: () => void;
}

export function TopBar({
  workspaces,
  activeWorkspace,
  environments,
  activeEnvironment,
  health,
  healthError,
  onSelectWorkspace,
  onCreateWorkspace,
  onEditWorkspace,
  onSelectEnvironment,
  onManageEnvironments,
  onOpenCommandPalette,
}: TopBarProps) {
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [envMenuOpen, setEnvMenuOpen] = useState(false);
  const wsMenuRef = useRef<HTMLDivElement>(null);
  const envMenuRef = useRef<HTMLDivElement>(null);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (wsMenuRef.current && !wsMenuRef.current.contains(event.target as Node)) {
        setWsMenuOpen(false);
      }
      if (envMenuRef.current && !envMenuRef.current.contains(event.target as Node)) {
        setEnvMenuOpen(false);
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
          <KodaLogo />
          <span className="text-sm font-semibold tracking-tight text-slate-100">Koda</span>
          <span className="rounded-md bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            LOCAL
          </span>
        </div>

        <div className="h-4 w-px bg-slate-800" />

        {/* Workspace Switcher */}
        <div className="relative" ref={wsMenuRef}>
          <button
            type="button"
            onClick={() => setWsMenuOpen((v) => !v)}
            className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-700 hover:bg-slate-800/70"
            aria-haspopup="listbox"
            aria-expanded={wsMenuOpen}
          >
            <Layers className="h-3.5 w-3.5 text-emerald-400" />
            <span className="max-w-44 truncate">
              {activeWorkspace?.name ?? "Loading workspaces..."}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          {wsMenuOpen && (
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
                          ? "bg-emerald-500/15 text-emerald-200"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectWorkspace(ws.id);
                          setWsMenuOpen(false);
                        }}
                        className="flex flex-1 items-center gap-2 truncate text-left"
                      >
                        <Check
                          className={`h-3.5 w-3.5 shrink-0 ${
                            selected ? "text-emerald-400 opacity-100" : "opacity-0"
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
                          setWsMenuOpen(false);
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
                    setWsMenuOpen(false);
                    onCreateWorkspace();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-400 hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Workspace
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Status Area: Quick Switcher + Environment Switcher + API Health */}
      <div className="flex items-center gap-2.5">
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Quick switcher & commands (Ctrl+K)"
            aria-label="Open Command Palette"
            className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-xs text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800/70 hover:text-slate-200 sm:flex"
          >
            <Search className="h-3.5 w-3.5" />
            <span>Quick Switch…</span>
            <kbd className="rounded border border-slate-800 bg-slate-900 px-1 py-0.2 font-mono text-[10px] text-slate-500">
              Ctrl+K
            </kbd>
          </button>
        )}

        <div className="relative" ref={envMenuRef}>
          <button
            type="button"
            onClick={() => setEnvMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs text-slate-200 hover:border-slate-700 hover:bg-slate-800/70"
            aria-haspopup="listbox"
            aria-expanded={envMenuOpen}
            title="Switch active environment"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                activeEnvironment ? "bg-emerald-400" : "bg-slate-500"
              }`}
            />
            <span className="max-w-36 truncate">
              {activeEnvironment?.name ?? "No Environment"}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>

          {envMenuOpen && (
            <div className="absolute right-0 z-40 mt-1.5 w-56 rounded-xl border border-slate-800 bg-slate-900 p-1.5 shadow-2xl">
              <div className="px-2 py-1 text-[10px] font-semibold tracking-wider text-slate-500 uppercase">
                Active Environment
              </div>
              <button
                type="button"
                onClick={() => {
                  onSelectEnvironment(null);
                  setEnvMenuOpen(false);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${
                  !activeEnvironment
                    ? "bg-slate-800 text-slate-100"
                    : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                }`}
              >
                <Check className={`h-3.5 w-3.5 ${!activeEnvironment ? "opacity-100" : "opacity-0"}`} />
                No Environment
              </button>

              <div className="mt-0.5 max-h-52 space-y-0.5 overflow-y-auto">
                {environments.map((env) => {
                  const selected = env.id === activeEnvironment?.id;
                  return (
                    <button
                      key={env.id}
                      type="button"
                      onClick={() => {
                        onSelectEnvironment(env.id);
                        setEnvMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs ${
                        selected
                          ? "bg-emerald-500/15 text-emerald-200"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <Check
                          className={`h-3.5 w-3.5 shrink-0 ${
                            selected ? "text-emerald-400 opacity-100" : "opacity-0"
                          }`}
                        />
                        <span className="truncate">{env.name}</span>
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        {env.variables.length}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mt-1.5 border-t border-slate-800 pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEnvMenuOpen(false);
                    onManageEnvironments();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-400 hover:bg-slate-800"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  Manage Environments
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-800 bg-slate-950/70 text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-800/70 hover:text-slate-100"
        >
          {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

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
