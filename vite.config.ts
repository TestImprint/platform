import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";
import path from "path";

export default defineConfig({
  plugins: [TanStackRouterVite(), react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    watch: {
      // The API restarts independently. Its sources and generated outputs must
      // not reload the browser while the API is temporarily unavailable.
      ignored: [
        ...[
          "src/server/**",
          "src/lib/codegen/**",
          "src/lib/reports/**",
          "src/lib/data-streams/**",
          "src/lib/quality-lab/**",
          "src/lib/browser-cloud/**",
          "test/**",
          "tests/**",
          "packages/*/{dist,build}/**",
          "examples/*/{dist,build}/**",
          ".github/**",
          "var/**",
          "backups/**",
          "logs/**",
          "coverage/**",
          "playwright-report/**",
          "docker-data/**",
          ".cache/**",
          ".turbo/**",
          "recorder/src-tauri/target/**",
          "recorder/test-apps/**/{bin,obj}/**",
        ].map((pattern) => path.resolve(__dirname, pattern).replaceAll("\\", "/")),
        "**/*.log",
        "**/*.tsbuildinfo",
        "**/*.{db,sqlite}{,-*}",
      ],
    },
    proxy: {
      // Anchored to `/api/` so paths like `/api-playground.html` aren't
      // accidentally proxied as API requests.
      "^/api/": {
        target: "http://127.0.0.1:3001",
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: {
          tanstack: ["react", "react-dom", "@tanstack/react-router", "@tanstack/react-query"],
          charts: ["recharts"],
          motion: ["framer-motion"],
        },
      },
    },
  },
});
