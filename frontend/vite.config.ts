import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "..", "");
  const proxyTarget = env.VITE_PROXY_TARGET || process.env.VITE_PROXY_TARGET || "http://127.0.0.1:8000";
  const devHost = env.VITE_HOST || process.env.VITE_HOST || "127.0.0.1";

  return {
    envDir: "..",
    plugins: [react(), tailwindcss()],
    server: {
      host: devHost,
      port: 5173,
      proxy: {
        "/api": {
          target: proxyTarget,
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: devHost,
      port: 4173,
      proxy: {
        "/api": {
          target: proxyTarget,
          changeOrigin: true,
        },
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            "react-vendor": ["react", "react-dom", "@tanstack/react-query", "zustand", "axios"],
            codemirror: [
              "@uiw/react-codemirror",
              "@codemirror/lang-json",
              "@codemirror/lang-html",
              "@codemirror/lang-xml",
              "@codemirror/theme-one-dark",
            ],
            recharts: ["recharts"],
          },
        },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: "./src/test/setup.ts",
    },
  };
});
