import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TopBar } from "../components/layout/TopBar";
import { WorkspaceModal } from "../components/workspaces/WorkspaceModal";
import { useAppStore } from "../store/useAppStore";
import type { Workspace } from "../types/workspace";

const mockWorkspaces: Workspace[] = [
  {
    id: "ws-1",
    name: "Default Workspace",
    description: "Main local workspace",
    history_retention_days: 30,
    default_timeout_ms: 30000,
    is_default: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "ws-2",
    name: "Payments API",
    description: "Microservices",
    history_retention_days: 60,
    default_timeout_ms: 15000,
    is_default: false,
    created_at: "2026-01-02T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
  },
];

describe("TopBar workspace and environment switcher", () => {
  it("lists workspaces and environments and triggers selection", () => {
    const onSelect = vi.fn();
    const onCreate = vi.fn();
    const onEdit = vi.fn();
    const onSelectEnv = vi.fn();
    const onManageEnvs = vi.fn();

    render(
      <TopBar
        workspaces={mockWorkspaces}
        activeWorkspace={mockWorkspaces[0]}
        environments={[
          {
            id: "env-1",
            workspace: "ws-1",
            name: "Staging",
            description: "",
            is_active: false,
            variables: [],
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
        ]}
        activeEnvironment={null}
        health={{
          status: "ok",
          service: "getman-api",
          checks: { database: { status: "ok" }, cache: { status: "ok" } },
        }}
        onSelectWorkspace={onSelect}
        onCreateWorkspace={onCreate}
        onEditWorkspace={onEdit}
        onSelectEnvironment={onSelectEnv}
        onManageEnvironments={onManageEnvs}
      />
    );

    expect(screen.getByText("API Online")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Default Workspace/i }));
    fireEvent.click(screen.getByText("Payments API"));
    expect(onSelect).toHaveBeenCalledWith("ws-2");

    fireEvent.click(screen.getByRole("button", { name: /No Environment/i }));
    fireEvent.click(screen.getByText("Staging"));
    expect(onSelectEnv).toHaveBeenCalledWith("env-1");
  });
});

describe("WorkspaceModal", () => {
  it("submits trimmed workspace payload on create", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <WorkspaceModal
        open={true}
        mode="create"
        onClose={onClose}
        onSubmit={onSubmit}
      />
    );

    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "  Analytics Lab  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Workspace" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Analytics Lab",
        history_retention_days: 30,
        default_timeout_ms: 30000,
      })
    );
  });
});

describe("useAppStore", () => {
  it("switches active section and toggles sidebar", () => {
    const store = useAppStore.getState();
    store.setActiveNavSection("monitors");
    expect(useAppStore.getState().activeNavSection).toBe("monitors");

    const before = useAppStore.getState().sidebarCollapsed;
    store.toggleSidebar();
    expect(useAppStore.getState().sidebarCollapsed).toBe(!before);

    store.setSidebarWidth(100);
    expect(useAppStore.getState().sidebarWidth).toBe(200);
    store.setSidebarWidth(900);
    expect(useAppStore.getState().sidebarWidth).toBe(540);

    store.setSplitRatio(0.05);
    expect(useAppStore.getState().splitRatio).toBe(0.18);
    store.setSplitRatio(0.95);
    expect(useAppStore.getState().splitRatio).toBe(0.82);
    store.setSplitRatio(Number.NaN);
    expect(useAppStore.getState().splitRatio).toBe(0.5);

    expect(useAppStore.getState().theme).toBe("dark");
    store.toggleTheme();
    expect(useAppStore.getState().theme).toBe("light");
    store.toggleTheme();
    expect(useAppStore.getState().theme).toBe("dark");
  });

  it("persists collapsed collection/folder nodes across section switches", () => {
    const store = useAppStore.getState();
    store.setCollectionNodeExpanded("col-1", true);
    expect(useAppStore.getState().collapsedCollectionNodes["col-1"]).toBeUndefined();

    store.toggleCollectionNode("col-1");
    expect(useAppStore.getState().collapsedCollectionNodes["col-1"]).toBe(true);

    // Switching sidebar nav tabs and returning keeps the collection collapsed
    store.setActiveNavSection("history");
    store.setActiveNavSection("collections");
    expect(useAppStore.getState().collapsedCollectionNodes["col-1"]).toBe(true);

    store.setCollectionNodeExpanded("col-1", true);
    expect(useAppStore.getState().collapsedCollectionNodes["col-1"]).toBeUndefined();
  });
});
