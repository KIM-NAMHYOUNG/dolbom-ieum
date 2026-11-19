import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": "http://localhost:8000" },
  },
  build: {
    outDir: "dist",
    // Vite's default wipe of dist crashes (0xC0000409) when the repo sits in a
    // Windows OneDrive folder. Leaving previous hashed files in place is safe:
    // index.html only references the assets from the latest build.
    emptyOutDir: false,
  },
});
