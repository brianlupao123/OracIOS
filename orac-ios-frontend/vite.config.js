import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { isStagingApiBase } from "./vite.demoPolicy.js";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const api = process.env.VITE_API_BASE_URL ?? env.VITE_API_BASE_URL;
  return {
    define: {
      __ORAC_STAGING_DEMO_BUILD__: JSON.stringify(isStagingApiBase(api))
    },
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        "/api": "http://localhost:5050",
        "/documents.html": "http://localhost:5050",
        "/document-data": "http://localhost:5050"
      }
    }
  };
});
