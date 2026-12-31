import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { NavSection } from "../types/workspace";

export type ThemeMode = "dark" | "light";

interface AppState {
  activeWorkspaceId: string | null;
  activeNavSection: NavSection;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  splitDirection: "vertical" | "horizontal";
  splitRatio: number;
  theme: ThemeMode;
  collapsedCollectionNodes: Record<string, boolean>;
  setActiveWorkspaceId: (id: string | null) => void;
  setActiveNavSection: (section: NavSection) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setSplitDirection: (dir: "vertical" | "horizontal") => void;
  setSplitRatio: (ratio: number) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  toggleCollectionNode: (id: string) => void;
  setCollectionNodeExpanded: (id: string, expanded: boolean) => void;
}

export const DEFAULT_SIDEBAR_WIDTH = 288;
export const DEFAULT_SPLIT_RATIO = 0.5;

// Migrate legacy localStorage key once so existing workspace selection is preserved.
if (typeof window !== "undefined") {
  try {
    if (!window.localStorage.getItem("koda-ui-state")) {
      const legacy = window.localStorage.getItem("getman-ui-state");
      if (legacy) {
        window.localStorage.setItem("koda-ui-state", legacy);
      }
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeWorkspaceId: null,
      activeNavSection: "collections",
      sidebarCollapsed: false,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      splitDirection: "vertical",
      splitRatio: DEFAULT_SPLIT_RATIO,
      theme: "dark",
      collapsedCollectionNodes: {},
      setActiveWorkspaceId: (id) => set({ activeWorkspaceId: id }),
      setActiveNavSection: (section) => set({ activeNavSection: section }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      setSidebarWidth: (width) =>
        set({
          sidebarWidth: Number.isFinite(width)
            ? Math.min(540, Math.max(200, Math.round(width)))
            : DEFAULT_SIDEBAR_WIDTH,
        }),
      setSplitDirection: (splitDirection) => set({ splitDirection }),
      setSplitRatio: (ratio) =>
        set({
          splitRatio: Number.isFinite(ratio)
            ? Math.min(0.82, Math.max(0.18, ratio))
            : DEFAULT_SPLIT_RATIO,
        }),
      setTheme: (theme) => set({ theme }),
      toggleTheme: () =>
        set((state) => ({ theme: state.theme === "dark" ? "light" : "dark" })),
      toggleCollectionNode: (id) =>
        set((state) => {
          const next = { ...(state.collapsedCollectionNodes ?? {}) };
          if (next[id]) {
            delete next[id];
          } else {
            next[id] = true;
          }
          return { collapsedCollectionNodes: next };
        }),
      setCollectionNodeExpanded: (id, expanded) =>
        set((state) => {
          const current = state.collapsedCollectionNodes ?? {};
          const isCollapsed = Boolean(current[id]);
          if (expanded && !isCollapsed) return state;
          if (!expanded && isCollapsed) return state;
          const next = { ...current };
          if (expanded) {
            delete next[id];
          } else {
            next[id] = true;
          }
          return { collapsedCollectionNodes: next };
        }),
    }),
    {
      name: "koda-ui-state",
    }
  )
);
