import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { fetchSavedRequest, useCollectionsTree } from "../../hooks/useCollections";
import { useActivateEnvironment, useEnvironments } from "../../hooks/useEnvironments";
import { useMonitorAlerts, useMonitors } from "../../hooks/useMonitoring";
import { useTestSuites } from "../../hooks/useTesting";
import {
  useCreateWorkspace,
  useDeleteWorkspace,
  useHealth,
  useUpdateWorkspace,
  useWorkspaces,
} from "../../hooks/useWorkspaces";
import { extractApiError } from "../../lib/api";
import { DEFAULT_SIDEBAR_WIDTH, useAppStore } from "../../store/useAppStore";
import { useRequestStore } from "../../store/useRequestStore";
import type { TestRunDetail } from "../../types/testing";
import type { NavSection, Workspace, WorkspacePayload } from "../../types/workspace";
import { AnalyticsDashboard } from "../analytics/AnalyticsDashboard";
import { CollectionsPanel } from "../collections/CollectionsPanel";
import { CommandPalette } from "../common/CommandPalette";
import { ConfirmModal } from "../common/Dialogs";
import { DocsPanel } from "../docs/DocsPanel";
import { DocsViewer } from "../docs/DocsViewer";
import { EnvironmentsPanel } from "../environments/EnvironmentsPanel";
import { HistoryPanel } from "../history/HistoryPanel";
import { MonitorsOverview } from "../monitoring/MonitorsOverview";
import { MonitorsPanel } from "../monitoring/MonitorsPanel";
import { MonitorWorkspace } from "../monitoring/MonitorWorkspace";
import { RequestBuilder } from "../request/RequestBuilder";
import { TestSuitesOverview } from "../testing/TestSuitesOverview";
import { TestSuitesPanel } from "../testing/TestSuitesPanel";
import { TestSuiteWorkspace } from "../testing/TestSuiteWorkspace";
import { WorkspaceModal } from "../workspaces/WorkspaceModal";
import { NavRail } from "./NavRail";
import { ResizeHandle } from "./ResizeHandle";
import { TopBar } from "./TopBar";

const SECTION_META: Record<NavSection, { title: string; phase?: string; summary: string }> = {
  collections: {
    title: "Collections",
    summary: "Organize requests into nested folders and import/export Postman v2.1.",
  },
  history: {
    title: "History",
    summary: "Filter and rerun previous requests in this workspace.",
  },
  environments: {
    title: "Environments",
    summary: "Manage global, collection, and environment variables with Fernet encryption.",
  },
  tests: {
    title: "Test Suites",
    summary: "Chain requests declaratively with JSONPath extractors, assertions, and schedules.",
  },
  monitors: {
    title: "Monitors",
    summary: "Track endpoint uptime, latency thresholds, and in-app failure/recovery alerts.",
  },
  docs: {
    title: "API Docs",
    summary: "Generate shareable Markdown/HTML docs and import/export OpenAPI 3.x specs.",
  },
  analytics: {
    title: "Analytics",
    summary: "Visualize request volume, success rates, slowest endpoints, and uptime history.",
  },
};

export function AppShell() {
  const {
    activeWorkspaceId,
    activeNavSection,
    sidebarCollapsed,
    sidebarWidth,
    splitDirection,
    theme,
    setActiveWorkspaceId,
    setActiveNavSection,
    toggleSidebar,
    setSidebarWidth,
    setSplitDirection,
    toggleTheme,
  } = useAppStore();

  const { data: workspaces = [], isLoading, isError } = useWorkspaces();
  const { data: health, isError: healthError } = useHealth();
  const createWorkspace = useCreateWorkspace();
  const updateWorkspace = useUpdateWorkspace();
  const deleteWorkspace = useDeleteWorkspace();

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");
  const [editingWorkspace, setEditingWorkspace] = useState<Workspace | null>(null);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string | null>(null);
  const [selectedMonitorId, setSelectedMonitorId] = useState<string | null>(null);
  const [selectedDocCollectionId, setSelectedDocCollectionId] = useState<string | null>(null);
  const [quickSuiteRun, setQuickSuiteRun] = useState<TestRunDetail | null>(null);
  const [envSwitchError, setEnvSwitchError] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [suiteDirty, setSuiteDirty] = useState(false);
  const [monitorDirty, setMonitorDirty] = useState(false);
  const [pendingNavAction, setPendingNavAction] = useState<{
    label: string;
    run: () => void;
  } | null>(null);
  const hydratedTabIdsRef = useRef<Set<string>>(new Set());

  const activeWorkspace = useMemo(() => {
    if (workspaces.length === 0) return null;
    const matched = workspaces.find((w) => w.id === activeWorkspaceId);
    return matched ?? workspaces.find((w) => w.is_default) ?? workspaces[0];
  }, [workspaces, activeWorkspaceId]);

  const { data: collections = [] } = useCollectionsTree(activeWorkspace?.id ?? null);
  const { data: environments = [] } = useEnvironments(activeWorkspace?.id ?? null);
  const { data: testSuites = [] } = useTestSuites(activeWorkspace?.id ?? null);
  const { data: monitors = [] } = useMonitors(activeWorkspace?.id ?? null);
  const { data: unreadAlerts = [] } = useMonitorAlerts({
    workspaceId: activeWorkspace?.id ?? null,
    unacknowledgedOnly: true,
  });
  const activateEnv = useActivateEnvironment();
  const activeEnvironment = useMemo(
    () => environments.find((e) => e.is_active) ?? null,
    [environments]
  );
  const selectedSuite = useMemo(
    () => testSuites.find((s) => s.id === selectedSuiteId) ?? null,
    [testSuites, selectedSuiteId]
  );
  const selectedMonitor = useMemo(
    () => monitors.find((m) => m.id === selectedMonitorId) ?? null,
    [monitors, selectedMonitorId]
  );
  const effectiveDocCollectionId = useMemo(() => {
    if (selectedDocCollectionId && collections.some((c) => c.id === selectedDocCollectionId)) {
      return selectedDocCollectionId;
    }
    return collections[0]?.id ?? null;
  }, [collections, selectedDocCollectionId]);

  const resolvedWorkspaceId = activeWorkspace?.id ?? null;

  useEffect(() => {
    if (!resolvedWorkspaceId) return;
    if (resolvedWorkspaceId !== activeWorkspaceId) {
      setActiveWorkspaceId(resolvedWorkspaceId);
    }
    useRequestStore.getState().setWorkspace(resolvedWorkspaceId);
    setSelectedSuiteId(null);
    setSelectedMonitorId(null);
    setSelectedDocCollectionId(null);
    setQuickSuiteRun(null);
    setSuiteDirty(false);
    setMonitorDirty(false);
    setEnvSwitchError(null);

    // Silently rehydrate clean saved-request tabs restored from localStorage so server auth masks stay intact
    const restoredTabs = useRequestStore.getState().tabs;
    for (const tab of restoredTabs) {
      if (!tab.savedRequestId || tab.isDirty || hydratedTabIdsRef.current.has(tab.id)) continue;
      hydratedTabIdsRef.current.add(tab.id);
      const tabId = tab.id;
      const savedId = tab.savedRequestId;
      void fetchSavedRequest(savedId)
        .then((saved) => {
          useRequestStore.getState().hydrateSavedTab(tabId, saved);
        })
        .catch((err) => {
          if ((err as { response?: { status?: number } })?.response?.status === 404) {
            useRequestStore.getState().unlinkDeletedRequest(savedId);
          }
        });
    }
  }, [resolvedWorkspaceId, activeWorkspaceId, setActiveWorkspaceId]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.shiftKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (key === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  function openSavedRequestInBuilder(requestId: string) {
    void fetchSavedRequest(requestId).then((req) => {
      useRequestStore.getState().openSavedRequest(req);
      setSelectedSuiteId(null);
      setSelectedMonitorId(null);
      setSuiteDirty(false);
      setMonitorDirty(false);
      setActiveNavSection("collections");
    });
  }

  function guardDirtyNavigation(label: string, action: () => void) {
    const isEditingSuite = activeNavSection === "tests" && selectedSuite && suiteDirty;
    const isEditingMonitor = activeNavSection === "monitors" && selectedMonitor && monitorDirty;
    if (isEditingSuite || isEditingMonitor) {
      setPendingNavAction({ label, run: action });
      return;
    }
    action();
  }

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
    useRequestStore.getState().removeWorkspace(id);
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
        environments={environments}
        activeEnvironment={activeEnvironment}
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
        onSelectEnvironment={(environmentId) => {
          if (!activeWorkspace) return;
          setEnvSwitchError(null);
          activateEnv.mutate(
            { workspace_id: activeWorkspace.id, environment_id: environmentId },
            {
              onError: (err) => setEnvSwitchError(extractApiError(err)),
            }
          );
        }}
        onManageEnvironments={() => setActiveNavSection("environments")}
        onOpenCommandPalette={() => setPaletteOpen(true)}
      />

      {envSwitchError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-200"
        >
          <span>Failed to switch environment: {envSwitchError}</span>
          <button
            type="button"
            onClick={() => setEnvSwitchError(null)}
            aria-label="Dismiss environment error"
            className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <NavRail
          activeSection={activeNavSection}
          sidebarCollapsed={sidebarCollapsed}
          unreadAlertsCount={unreadAlerts.length}
          onSelectSection={(section) => {
            if (section === activeNavSection) return;
            guardDirtyNavigation("switch sections", () => setActiveNavSection(section));
          }}
          onToggleSidebar={toggleSidebar}
        />

        {!sidebarCollapsed && activeNavSection !== "analytics" && (
          <>
            <aside
              style={{ width: `${sidebarWidth}px` }}
              className="flex shrink-0 flex-col border-r border-slate-800 bg-slate-900/40"
            >
              <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
                <span className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
                  {sectionInfo.title}
                </span>
                {sectionInfo.phase && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">
                    {sectionInfo.phase}
                  </span>
                )}
              </div>

              {activeNavSection === "collections" ? (
                <div className="min-h-0 flex-1">
                  <CollectionsPanel workspaceId={activeWorkspace?.id ?? null} />
                </div>
              ) : activeNavSection === "history" ? (
                <div className="min-h-0 flex-1">
                  <HistoryPanel workspaceId={activeWorkspace?.id ?? null} />
                </div>
              ) : activeNavSection === "environments" ? (
                <div className="min-h-0 flex-1">
                  <EnvironmentsPanel workspaceId={activeWorkspace?.id ?? null} />
                </div>
              ) : activeNavSection === "tests" ? (
                <div className="min-h-0 flex-1">
                  <TestSuitesPanel
                    workspaceId={activeWorkspace?.id ?? null}
                    selectedSuiteId={selectedSuiteId}
                    onSelectSuite={(id) => {
                      if (id === selectedSuiteId) return;
                      guardDirtyNavigation("switch test suites", () => {
                        setQuickSuiteRun(null);
                        setSelectedSuiteId(id);
                      });
                    }}
                    onQuickRunComplete={(suiteId, run) => {
                      setSelectedSuiteId(suiteId);
                      setQuickSuiteRun(run);
                    }}
                  />
                </div>
              ) : activeNavSection === "monitors" ? (
                <div className="min-h-0 flex-1">
                  <MonitorsPanel
                    workspaceId={activeWorkspace?.id ?? null}
                    environments={environments}
                    selectedMonitorId={selectedMonitorId}
                    unacknowledgedAlerts={unreadAlerts.length}
                    onSelectMonitor={(id) => {
                      if (id === selectedMonitorId) return;
                      guardDirtyNavigation("switch monitors", () => setSelectedMonitorId(id));
                    }}
                  />
                </div>
              ) : activeNavSection === "docs" ? (
                <div className="min-h-0 flex-1">
                  <DocsPanel
                    workspaceId={activeWorkspace?.id ?? null}
                    selectedCollectionId={effectiveDocCollectionId}
                    onSelectCollection={setSelectedDocCollectionId}
                  />
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center p-5 text-center">
                  <p className="text-xs leading-relaxed text-slate-400">{sectionInfo.summary}</p>
                </div>
              )}
            </aside>
            <ResizeHandle
              orientation="vertical"
              ariaLabel="Resize sidebar"
              onResize={(delta) => setSidebarWidth(useAppStore.getState().sidebarWidth + delta)}
              onReset={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
            />
          </>
        )}

        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {isLoading ? (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
              Connecting to local Koda API...
            </div>
          ) : isError ? (
            <div className="mx-auto my-auto max-w-md rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-200">
              <p className="font-semibold">Unable to reach Koda backend</p>
              <p className="mt-1 text-xs text-rose-300/90">
                Ensure the Django API is running on port 8000 (see README.md for Windows and Docker
                startup scripts).
              </p>
            </div>
          ) : activeNavSection === "analytics" ? (
            <AnalyticsDashboard workspaceId={activeWorkspace?.id ?? null} />
          ) : activeNavSection === "docs" ? (
            <DocsViewer collectionId={effectiveDocCollectionId} />
          ) : activeNavSection === "monitors" && activeWorkspace ? (
            selectedMonitor ? (
              <MonitorWorkspace
                key={selectedMonitor.id}
                workspaceId={activeWorkspace.id}
                monitor={selectedMonitor}
                environments={environments}
                onBackToBuilder={() => {
                  setSelectedMonitorId(null);
                  setMonitorDirty(false);
                  setActiveNavSection("collections");
                }}
                onSelectMonitor={(id) => {
                  setMonitorDirty(false);
                  setSelectedMonitorId(id);
                }}
                onOpenRequest={(requestId) =>
                  guardDirtyNavigation("open the request in Builder", () =>
                    openSavedRequestInBuilder(requestId)
                  )
                }
                onDirtyChange={setMonitorDirty}
              />
            ) : (
              <MonitorsOverview
                workspaceId={activeWorkspace.id}
                environments={environments}
                onSelectMonitor={(id) => setSelectedMonitorId(id)}
                onBackToBuilder={() => setActiveNavSection("collections")}
              />
            )
          ) : activeNavSection === "tests" && activeWorkspace ? (
            selectedSuite ? (
              <TestSuiteWorkspace
                key={selectedSuite.id}
                workspaceId={activeWorkspace.id}
                suite={selectedSuite}
                environments={environments}
                initialRun={quickSuiteRun}
                onBackToBuilder={() => {
                  setSelectedSuiteId(null);
                  setSuiteDirty(false);
                  setActiveNavSection("collections");
                }}
                onSelectSuite={(id) => {
                  setQuickSuiteRun(null);
                  setSuiteDirty(false);
                  setSelectedSuiteId(id);
                }}
                onOpenRequest={(requestId) =>
                  guardDirtyNavigation("open the request in Builder", () =>
                    openSavedRequestInBuilder(requestId)
                  )
                }
                onDirtyChange={setSuiteDirty}
              />
            ) : (
              <TestSuitesOverview
                workspaceId={activeWorkspace.id}
                onSelectSuite={(id) => {
                  setQuickSuiteRun(null);
                  setSelectedSuiteId(id);
                }}
                onQuickRunComplete={(suiteId, run) => {
                  setSelectedSuiteId(suiteId);
                  setQuickSuiteRun(run);
                }}
                onBackToBuilder={() => setActiveNavSection("collections")}
              />
            )
          ) : (
            <RequestBuilder
              workspaceId={activeWorkspace?.id ?? null}
              activeEnvironmentId={activeEnvironment?.id ?? null}
            />
          )}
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

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        collections={collections}
        environments={environments}
        activeEnvironment={activeEnvironment}
        workspaces={workspaces}
        activeWorkspace={activeWorkspace}
        theme={theme}
        onOpenRequest={(requestId) => {
          openSavedRequestInBuilder(requestId);
        }}
        onSelectEnvironment={(environmentId) => {
          if (!activeWorkspace) return;
          setEnvSwitchError(null);
          activateEnv.mutate(
            { workspace_id: activeWorkspace.id, environment_id: environmentId },
            { onError: (err) => setEnvSwitchError(extractApiError(err)) }
          );
        }}
        onSelectWorkspace={setActiveWorkspaceId}
        onCreateTab={() => {
          useRequestStore.getState().createTab();
          setSelectedSuiteId(null);
          setSelectedMonitorId(null);
          setActiveNavSection("collections");
        }}
        onToggleTheme={toggleTheme}
        onToggleSplit={() =>
          setSplitDirection(splitDirection === "vertical" ? "horizontal" : "vertical")
        }
        onToggleSidebar={toggleSidebar}
        onNavigateSection={(section) => {
          if (section === activeNavSection) return;
          guardDirtyNavigation("switch sections", () => setActiveNavSection(section));
        }}
      />

      <ConfirmModal
        open={Boolean(pendingNavAction)}
        title="Unsaved Changes"
        message={`You have unsaved changes. Discard them and ${pendingNavAction?.label ?? "continue"}?`}
        confirmLabel="Discard Changes"
        onClose={() => setPendingNavAction(null)}
        onConfirm={async () => {
          const action = pendingNavAction;
          setPendingNavAction(null);
          setSuiteDirty(false);
          setMonitorDirty(false);
          action?.run();
        }}
      />
    </div>
  );
}
