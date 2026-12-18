// Optional live probes. Opt-in only (--probe). GET requests, no credentials, no redirects, size and time limits.
// Probing a Fly app that has auto-stop enabled can wake a stopped machine; that is the only side effect.
const MAX_BYTES = 512 * 1024;

function allowedBase(rawUrl, { expectedHost, allowLoopback, label }) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (loopback) {
    if (!allowLoopback) throw new Error(`${label} is a loopback address; this is only allowed in tests (--allow-loopback).`);
    return url;
  }
  if (url.protocol !== "https:") throw new Error(`${label} must use https.`);
  if (url.username || url.password) throw new Error(`${label} must not contain credentials.`);
  if (expectedHost && url.hostname.toLowerCase() !== expectedHost) {
    throw new Error(`${label} host must be ${expectedHost} for this target.`);
  }
  return url;
}

async function getText(fetchImpl, url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { method: "GET", redirect: "manual", signal: controller.signal, headers: { accept: "*/*" } });
    const reader = response.body?.getReader ? response.body.getReader() : null;
    let text = "";
    if (reader) {
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_BYTES) {
          controller.abort();
          throw new Error("Response was larger than the probe limit.");
        }
        chunks.push(value);
      }
      text = Buffer.concat(chunks).toString("utf8");
    } else {
      text = await response.text();
    }
    return { status: response.status, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeHealth({ apiBaseUrl, expectedHost, allowLoopback = false, fetchImpl = globalThis.fetch, timeoutMs = 10000, now = new Date() }) {
  const base = allowedBase(apiBaseUrl, { expectedHost, allowLoopback, label: "API probe URL" });
  const target = new URL("/healthz", base);
  const { status, text } = await getText(fetchImpl, target.toString(), timeoutMs);
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status_code: status, observed_at: now.toISOString(), source: "probe", body };
}

const FLY_API_PATTERN = /https:\/\/([a-z0-9-]+)\.fly\.dev\/api/gi;

export async function probeFrontendBundle({ frontendUrl, allowLoopback = false, extraNeedles = [], fetchImpl = globalThis.fetch, timeoutMs = 10000, maxAssets = 6 }) {
  const base = allowedBase(frontendUrl, { allowLoopback, label: "Frontend URL" });
  if (/\.fly\.dev$/i.test(base.hostname)) throw new Error("Frontend URL points at a Fly API host, not the portal.");
  const index = await getText(fetchImpl, base.toString(), timeoutMs);
  if (index.status !== 200) throw new Error(`Frontend index returned HTTP ${index.status}.`);
  const sources = [...index.text.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((match) => match[1]);
  const assets = [];
  for (const source of sources) {
    const assetUrl = new URL(source, base);
    // Same origin only: never follow a script to a third-party host.
    if (assetUrl.origin !== base.origin) continue;
    if (assets.length >= maxAssets) break;
    assets.push(assetUrl);
  }
  const hosts = new Set();
  const needlesFound = new Set();
  let scanned = 0;
  for (const assetUrl of assets) {
    const { status, text } = await getText(fetchImpl, assetUrl.toString(), timeoutMs);
    if (status !== 200) continue;
    scanned += 1;
    for (const match of text.matchAll(FLY_API_PATTERN)) hosts.add(`${match[1].toLowerCase()}.fly.dev`);
    for (const needle of extraNeedles) if (text.includes(needle)) needlesFound.add(needle);
  }
  return { api_hosts_in_bundle: [...hosts].sort(), extra_needles_found: [...needlesFound], assets_scanned: scanned, source: "probe" };
}
