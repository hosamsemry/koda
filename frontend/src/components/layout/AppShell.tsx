import { Clock, Database, ShieldCheck, Sliders, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import {
  useCreateWorkspace,
  useDeleteWorkspace,
  useHealth,
  useUpdateWorkspace,
  useWorkspaces,
} from "../../hooks/useWorkspaces";
import { useAppStore } from "../../store/useAppStore";
import type { NavSection, Workspace, WorkspacePayload } from "../../types/workspace";
import { WorkspaceModal } from "../workspaces/WorkspaceModal";
import { NavRail } from "./NavRail";
import { TopBar } from "./TopBar";

const SECTION_META: Record<NavSection, { title: string; phase: string; summary: string }> = {
  collections: {
    title: "Collections",
    phase: "Phase 3",
    summary: "Organize requests into nested folders, duplicate items, and import Postman v2.1.",
  },
  history: {
    title: "Request History",
    phase: "Phase 2",
    summary: "Inspect past executions, filter by method/status/URL, and rerun with one click.",
  },
  environments: {
    title: "Environments",
    phase: "Phase 3",
    summary: "Manage global, collection, and environment variables with Fernet encryption.",
  },
  tests: {
    title: "Automated Test Suites",
    phase: "Phase 4",
    summary: "Chain requests declaratively with JSONPath extractors, assertions, and Celery schedules.",
  },
  monitors: {
    title: "API Monitors",
    phase: "Phase 5",
    summary: "Track endpoint uptime, latency thresholds, and in-app failure/recovery alerts.",
  },
  docs: {
    title: "API Documentation",
    phase: "Phase 6",
    summary: "Generate shareable Markdown/HTML docs and import/export OpenAPI 3.x specs.",
  },
  analytics: {
    title: "Dashboard & Analytics",
    phase: "Phase 5",
    summary: "Visualize request volume, success rates, slowest endpoints, and uptime history.",
  },
};

export function AppShell() {
  const {
    activeWorkspaceId,
    activeNavSection,
    sidebarCollapsed,
    setActiveWorkspaceId,
    setActiveNavSection,
    toggleSidebar,
  } = useAppStore();

  const { data: workspaces = [], isLoading, isError } = useWorkspaces();
  const { data: health, isError: healthError } = useHealth();
  const createWorkspace = useCreateWorkspace();
  const updateWorkspace = useUpdateWorkspace();
  const deleteWorkspace = useDeleteWorkspace();

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");
  const [editingWorkspace, setEditingWorkspace] = useState<Workspace | null>(null);

  const activeWorkspace = useMemo(() => {
    if (workspaces.length === 0) return null;
    const matched = workspaces.find((w) => w.id === activeWorkspaceId);
    return matched ?? workspaces.find((w) => w.is_default) ?? workspaces[0];
  }, [workspaces, activeWorkspaceId]);

  useEffect(() => {
    if (activeWorkspace && activeWorkspace.id !== activeWorkspaceId) {
      setActiveWorkspaceId(activeWorkspace.id);
    }
  }, [activeWorkspace, activeWorkspaceId, setActiveWorkspaceId]);

  async function handleModalSubmit(payload: WorkspacePayload) {
    if (modalMode === "create") {
      const created = await createWorkspace.mutateAsync(payload);
      setActiveWorkspaceId(created.id);
    } else if (editingWorkspace) {
      await updateWorkspace.mutateAsync({ id: editingWorkspace.id, payload });
    }
  }

  async function handleDeleteWorkspace(id: string) {
    await deleteWorkspace.mutateAsync(id);
    if (activeWorkspaceId === id) {
      setActiveWorkspaceId(null);
    }
  }

  const sectionInfo = SECTION_META[activeNavSection];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <TopBar
        workspaces={workspaces}
        activeWorkspace={activeWorkspace}
        health={health}
        healthError={healthError}
        onSelectWorkspace={setActiveWorkspaceId}
        onCreateWorkspace={() => {
          setModalMode("create");
          setEditingWorkspace(null);
          setModalOpen(true);
        }}
        onEditWorkspace={(ws) => {
          setModalMode("edit");
          setEditingWorkspace(ws);
          setModalOpen(true);
        }}
      />

      <div className="flex min-h-0 flex-1">
        <NavRail
          activeSection={activeNavSection}
          sidebarCollapsed={sidebarCollapsed}
          onSelectSection={setActiveNavSection}
          onToggleSidebar={toggleSidebar}
        />

        {!sidebarCollapsed && (
          <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800 bg-slate-900/40">
            <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
              <span className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
                {sectionInfo.title}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-400">
                {sectionInfo.phase}
              </span>
            </div>
            <div className="flex flex-1 flex-col items-center justify-center p-5 text-center">
              <p className="text-xs leading-relaxed text-slate-400">{sectionInfo.summary}</p>
            </div>
          </aside>
        )}

        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
              Connecting to local Getman API...
            </div>
          ) : isError ? (
            <div className="mx-auto my-auto max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-200">
              <p className="font-semibold">Unable to reach Getman backend</p>
              <p className="mt-1 text-xs text-rose-300/90">
                Ensure the Django API is running on port 8000 (see README.md for Windows and Docker
                startup scripts).
              </p>
            </div>
          ) : activeWorkspace ? (
            <div className="mx-auto w-full max-w-4xl space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-5">
                <div>
                  <div className="flex items-center gap-2">
                    <h1 className="text-lg font-semibold text-slate-100">{activeWorkspace.name}</h1>
                    {activeWorkspace.is_default && (
                      <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300 ring-1 ring-amber-500/30">
                        Default
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-slate-400">
                    {activeWorkspace.description || "Local workspace ready for API testing."}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setModalMode("edit");
                    setEditingWorkspace(activeWorkspace);
                    setModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Sliders className="h-3.5 w-3.5" />
                  Workspace Settings
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Clock className="h-3.5 w-3.5 text-amber-400" />
                    Default Timeout
                  </div>
                  <div className="mt-2 font-mono text-xl font-semibold text-slate-100">
                    {(activeWorkspace.default_timeout_ms / 1000).toFixed(0)}s
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {activeWorkspace.default_timeout_ms} ms
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Database className="h-3.5 w-3.5 text-sky-400" />
                    History Retention
                  </div>
                  <div className="mt-2 font-mono text-xl font-semibold text-slate-100">
                    {activeWorkspace.history_retention_days} days
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Auto-pruned by Celery Beat
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    Security Mode
                  </div>
                  <div className="mt-2 font-mono text-xl font-semibold text-slate-100">
                    Local Open
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    Fernet secrets · Any IP allowed
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
                  <Sparkles className="h-4 w-4" />
                  Phase 1 Foundation Active
                </div>
                <p className="mt-2 text-sm text-slate-300">
                  Workspaces, PostgreSQL + Redis health checks, Fernet encryption, structured
                  logging, and Celery worker infrastructure are live. Next up in{" "}
                  <span className="font-semibold text-slate-100">Phase 2</span>: the split-pane
                  HTTP Request Builder, authentication tabs, and Request History engine.
                </p>
              </div>
            </div>
          ) : null}
        </main>
      </div>

      <WorkspaceModal
        open={modalOpen}
        mode={modalMode}
        workspace={editingWorkspace}
        canDelete={workspaces.length > 1}
        isSubmitting={createWorkspace.isPending || updateWorkspace.isPending}
        isDeleting={deleteWorkspace.isPending}
        onClose={() => setModalOpen(false)}
        onSubmit={handleModalSubmit}
        onDelete={handleDeleteWorkspace}
      />
    </div>
  );
}
