// Reads the committed deploy files (read-only) to learn which app and API each environment means.
import { readFileSync } from "node:fs";
import path from "node:path";

const stripComments = (text) => text.split(/\r?\n/).filter((line) => !/^\s*#/.test(line)).join("\n");

export function parseFlyToml(text) {
  const body = stripComments(text);
  const pick = (regex) => regex.exec(body)?.[1] ?? null;
  const minimum = pick(/^\s*min_machines_running\s*=\s*(\d+)/m);
  return {
    app: pick(/^\s*app\s*=\s*"([^"]+)"/m),
    primary_region: pick(/^\s*primary_region\s*=\s*"([^"]+)"/m),
    min_machines_running: minimum === null ? null : Number(minimum),
    health_path: pick(/\[checks\.health\][\s\S]*?^\s*path\s*=\s*"([^"]+)"/m),
    store_driver: pick(/^\s*STORE_DRIVER\s*=\s*"([^"]+)"/m)
  };
}

export function parseRenderYaml(text) {
  const match = /key:\s*VITE_API_BASE_URL\s*\r?\n\s*value:\s*(\S+)/.exec(text);
  return { api_base_url: match ? match[1].replace(/^["']|["']$/g, "") : null };
}

export function normalizeApiBase(url) {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url.trim());
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export function environmentsFromConfig({ productionToml, stagingToml, renderYaml }) {
  const issues = [];
  const build = (name, toml) => {
    if (toml == null) {
      issues.push(`${name} deploy file is missing.`);
      return null;
    }
    const parsed = parseFlyToml(toml);
    if (!parsed.app) {
      issues.push(`${name} deploy file names no app.`);
      return null;
    }
    const host = `${parsed.app}.fly.dev`;
    return { ...parsed, host, api_base: `https://${host}/api` };
  };
  const production = build("Production (fly.toml)", productionToml);
  const staging = build("Staging (fly.staging.toml)", stagingToml);
  if (production && staging && production.app === staging.app) issues.push("Production and staging deploy files name the same Fly app.");
  const blueprint = renderYaml == null ? null : normalizeApiBase(parseRenderYaml(renderYaml).api_base_url);
  return { production, staging, frontend_blueprint_api_base: blueprint, issues };
}

export function loadRepoConfig(repoRoot) {
  const read = (relative) => {
    try {
      return readFileSync(path.join(repoRoot, relative), "utf8");
    } catch {
      return null;
    }
  };
  return environmentsFromConfig({
    productionToml: read("orac-backend/fly.toml"),
    stagingToml: read("orac-backend/fly.staging.toml"),
    renderYaml: read("orac-ios-frontend/render.yaml")
  });
}
