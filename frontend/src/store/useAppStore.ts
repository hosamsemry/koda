import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { NavSection } from "../types/workspace";

interface AppState {
  activeWorkspaceId: string | null;
  activeNavSection: NavSection;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  splitDirection: "vertical" | "horizontal";
  splitRatio: number;
  setActiveWorkspaceId: (id: string | null) => void;
  setActiveNavSection: (section: NavSection) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setSplitDirection: (dir: "vertical" | "horizontal") => void;
  setSplitRatio: (ratio: number) => void;
}

export const DEFAULT_SIDEBAR_WIDTH = 288;
export const DEFAULT_SPLIT_RATIO = 0.5;

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeWorkspaceId: null,
      activeNavSection: "collections",
      sidebarCollapsed: false,
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      splitDirection: "vertical",
      splitRatio: DEFAULT_SPLIT_RATIO,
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
    }),
    {
      name: "getman-ui-state",
    }
  )
);
