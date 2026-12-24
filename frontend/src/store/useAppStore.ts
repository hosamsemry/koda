import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { NavSection } from "../types/workspace";

interface AppState {
  activeWorkspaceId: string | null;
  activeNavSection: NavSection;
  sidebarCollapsed: boolean;
  setActiveWorkspaceId: (id: string | null) => void;
  setActiveNavSection: (section: NavSection) => void;
  toggleSidebar: () => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeWorkspaceId: null,
      activeNavSection: "collections",
      sidebarCollapsed: false,
      setActiveWorkspaceId: (id) => set({ activeWorkspaceId: id }),
      setActiveNavSection: (section) => set({ activeNavSection: section }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
    }),
    {
      name: "getman-ui-state",
    }
  )
);
