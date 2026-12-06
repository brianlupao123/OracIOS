// Local sandbox only: same as vite.config.js but proxies /api to the sandbox API.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
const api = process.env.SANDBOX_API || "http://localhost:5072";
export default defineConfig({ plugins: [react()], server: { port: Number(process.env.SANDBOX_WEB_PORT || 5190), proxy: { "/api": api } } });
