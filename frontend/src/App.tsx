import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";

import { SecretHostConfirmDialog } from "./components/common/SecretHostConfirmDialog";
import { AppShell } from "./components/layout/AppShell";
import { useAppStore } from "./store/useAppStore";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  const theme = useAppStore((s) => s.theme);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light") {
      root.classList.remove("dark");
      root.classList.add("light");
    } else {
      root.classList.remove("light");
      root.classList.add("dark");
    }
  }, [theme]);

  return (
    <QueryClientProvider client={queryClient}>
      <AppShell />
      <SecretHostConfirmDialog />
    </QueryClientProvider>
  );
}

export default App;
