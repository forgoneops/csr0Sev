#!/usr/bin/env bun
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve } from "node:path";

type GateStatus = "PASS" | "FAIL" | "SKIP";

interface GateResult {
  id: string;
  name: string;
  status: GateStatus;
  summary: string;
  details: string[];
}

const ROOT = resolve(import.meta.dir, "..");
const NO_BINARY = process.argv.includes("--no-binary");

const EXCLUDED_DIRS = new Set([
  "test",
  "tests",
  "__tests__",
  "node_modules",
  "target",
  ".generated",
  "dist",
  ".git",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".ico",
  ".webp",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".deb",
  ".AppImage",
  ".wasm",
  ".bin",
]);

const SAFE_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "example.net",
  "localhost",
  "caesar.local",
  "test.local",
  "invalid",
]);

// Modules that intentionally define ad/tracker denylists for the privacy blocker.
const AD_BLOCKLIST_ALLOWLIST = new Set([
  "modules/caesar-engines/src/index.ts",
]);

function isTestFile(name: string): boolean {
  return /\.(test|spec)\.[A-Za-z0-9]+$/i.test(name) || /_test\.[A-Za-z0-9]+$/i.test(name);
}

function walkFiles(dir: string, filter: (filePath: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        stack.push(fullPath);
      } else if (entry.isFile()) {
        if (isTestFile(entry.name)) continue;
        if (filter(fullPath)) results.push(fullPath);
      }
    }
  }
  results.sort();
  return results;
}

function isTextFile(filePath: string): boolean {
  if (BINARY_EXTENSIONS.has(extname(filePath).toLowerCase())) return false;
  try {
    const st = statSync(filePath);
    if (st.size > 2 * 1024 * 1024) return false;
  } catch {
    return false;
  }
  return true;
}

// ── Gate A: Consumer Leak Check ──────────────────────────────────────────────

function runGateA(): GateResult {
  const scanRoots = [
    "core",
    "modules",
    "themes",
    "native/src-tauri/src",
    "packaging",
  ];
  const files = scanRoots.flatMap((rel) =>
    walkFiles(join(ROOT, rel), (p) => isTextFile(p)),
  );

  const leakRules: Array<{ label: string; regex: RegExp; isAdDomain?: boolean }> = [
    { label: "personal path (/home/kbat)", regex: /\/home\/kbat\b/i },
    { label: "personal email (kbat@)", regex: /\bkbat@/i },
    { label: "OpenAI-style API key", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
    { label: "GitHub PAT (ghp_)", regex: /\bghp_[A-Za-z0-9_]*/ },
    { label: "Google API key (AIza)", regex: /\bAIza[0-9A-Za-z_-]*/ },
    { label: "ad/tracker domain (doubleclick.net)", regex: /\bdoubleclick\.net\b/i, isAdDomain: true },
    { label: "ad/tracker domain (googlesyndication.com)", regex: /\bgooglesyndication\.com\b/i, isAdDomain: true },
    { label: "ad/tracker domain (google-analytics.com)", regex: /\bgoogle-analytics\.com\b/i, isAdDomain: true },
  ];

  const emailRegex = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
  const findings: string[] = [];

  for (const filePath of files) {
    const content = readFileSync(filePath, "utf8");
    if (content.includes("\0")) continue;
    const relPath = relative(ROOT, filePath).replaceAll("\\", "/");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of leakRules) {
        if (rule.isAdDomain && AD_BLOCKLIST_ALLOWLIST.has(relPath)) continue;
        if (rule.regex.test(line)) {
          findings.push(`${relPath}:${i + 1} — ${rule.label}`);
        }
      }

      emailRegex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = emailRegex.exec(line)) !== null) {
        const domain = m[1].toLowerCase();
        if (!SAFE_EMAIL_DOMAINS.has(domain)) {
          findings.push(`${relPath}:${i + 1} — personal email (${m[0]})`);
        }
      }
    }
  }

  if (findings.length > 0) {
    return {
      id: "Gate A",
      name: "Consumer Leak Check",
      status: "FAIL",
      summary: `${findings.length} leak finding(s) across ${files.length} files`,
      details: findings.slice(0, 30),
    };
  }

  return {
    id: "Gate A",
    name: "Consumer Leak Check",
    status: "PASS",
    summary: `0 leaks across ${files.length} non-test source files`,
    details: [],
  };
}

// ── Gate B: Zero Border-Radius Look Gate ─────────────────────────────────────

function isZeroRadiusValue(rawValue: string): boolean {
  const cleaned = rawValue
    .replace(/!important/gi, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim()
    .toLowerCase();
  if (!cleaned || cleaned === "none" || cleaned === "inherit" || cleaned === "initial" || cleaned === "unset") {
    return true;
  }
  const tokens = cleaned.split(/[\s/]+/).filter(Boolean);
  for (const token of tokens) {
    if (/^var\(--/.test(token)) return false;
    const m = token.match(/^([+-]?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/);
    if (!m) return false;
    const num = Number.parseFloat(m[1]);
    if (!Number.isFinite(num) || num !== 0) return false;
  }
  return tokens.length > 0;
}

function runGateB(): GateResult {
  const cssRoots = ["core", "modules", "themes"];
  const cssFiles = cssRoots.flatMap((rel) =>
    walkFiles(join(ROOT, rel), (p) => extname(p).toLowerCase() === ".css"),
  );

  const violations: string[] = [];
  const radiusProp = /\bborder(?:-(?:top|bottom)-(?:left|right))?-radius\s*:\s*([^;}\n]+)/gi;

  for (const filePath of cssFiles) {
    const relPath = relative(ROOT, filePath).replaceAll("\\", "/");
    const content = readFileSync(filePath, "utf8");
    const stripped = content.replace(/\/\*[\s\S]*?\*\//g, (match) =>
      match.replace(/[^\n]/g, " "),
    );
    const lines = stripped.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      radiusProp.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = radiusProp.exec(line)) !== null) {
        const value = m[1].trim();
        if (!isZeroRadiusValue(value)) {
          violations.push(`${relPath}:${i + 1} — border-radius: ${value}`);
        }
      }
    }
  }

  if (violations.length > 0) {
    return {
      id: "Gate B",
      name: "Zero Border-Radius Look Gate",
      status: "FAIL",
      summary: `${violations.length} non-zero border-radius violation(s) across ${cssFiles.length} CSS files`,
      details: violations.slice(0, 30),
    };
  }

  return {
    id: "Gate B",
    name: "Zero Border-Radius Look Gate",
    status: "PASS",
    summary: `All border-radius values are 0 across ${cssFiles.length} CSS files`,
    details: [],
  };
}

// ── Gate C: Native Embedded Assets Parity ────────────────────────────────────

function runGateC(): GateResult {
  const indexHtmlPath = join(ROOT, "core/shell-screen/index.html");
  const buildShPath = join(ROOT, "native/embed-assets.ts");
  const windowsPs1Path = join(ROOT, "packaging/windows/build-windows.ps1");

  if (!existsSync(indexHtmlPath) || !existsSync(buildShPath)) {
    return {
      id: "Gate C",
      name: "Native Embedded Assets Parity",
      status: "FAIL",
      summary: "Missing core/shell-screen/index.html or native/embed-assets.ts",
      details: [],
    };
  }

  const html = readFileSync(indexHtmlPath, "utf8");
  const buildSh = readFileSync(buildShPath, "utf8");

  const requiredAssets = new Set<string>([
    "/themes/neo-roma/theme.css",
    "/themes/neutral/theme.css",
  ]);

  const scriptRegex = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRegex.exec(html)) !== null) {
    if (m[1].startsWith("/")) requiredAssets.add(m[1]);
  }

  const linkRegex = /<link\b[^>]*>/gi;
  while ((m = linkRegex.exec(html)) !== null) {
    const tag = m[0];
    if (!/\brel=["']stylesheet["']/i.test(tag)) continue;
    const hrefMatch = tag.match(/\bhref=["']([^"']+)["']/i);
    if (hrefMatch && hrefMatch[1].startsWith("/")) {
      requiredAssets.add(hrefMatch[1]);
    }
  }

  const entriesMatch = buildSh.match(/Object\.entries\(\{([\s\S]*?)\}\)/);
  if (!entriesMatch) {
    return {
      id: "Gate C",
      name: "Native Embedded Assets Parity",
      status: "FAIL",
      summary: "Could not parse EMBEDDED_FILES Object.entries({...}) in native/embed-assets.ts",
      details: [],
    };
  }

  const embeddedKeys = new Set<string>();
  const keyRegex = /["'](\/[^"']+)["']\s*:/g;
  while ((m = keyRegex.exec(entriesMatch[1])) !== null) {
    embeddedKeys.add(m[1]);
  }

  const missing: string[] = [];
  for (const asset of Array.from(requiredAssets).sort()) {
    if (!embeddedKeys.has(asset)) {
      missing.push(`Missing from native/embed-assets.ts EMBEDDED_FILES: ${asset}`);
    }
  }

  // Both packagers must use the shared map; an inline copy is how the Windows build drifted before.
  for (const [label, file] of [["native/build.sh", join(ROOT, "native/build.sh")], ["packaging/windows/build-windows.ps1", windowsPs1Path]] as const) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    if (!text.includes("embed-assets.ts")) missing.push(`${label} does not call native/embed-assets.ts`);
    if (/Object\.entries\(\{/.test(text) || /"\/src\/client\.js"/.test(text)) missing.push(`${label} carries its own inline asset map`);
  }

  if (missing.length > 0) {
    return {
      id: "Gate C",
      name: "Native Embedded Assets Parity",
      status: "FAIL",
      summary: `${missing.length} of ${requiredAssets.size} required asset(s) missing from native/embed-assets.ts`,
      details: missing,
    };
  }

  return {
    id: "Gate C",
    name: "Native Embedded Assets Parity",
    status: "PASS",
    summary: `All ${requiredAssets.size} HTML/theme assets present in native/embed-assets.ts, used by Linux and Windows builds`,
    details: [],
  };
}

// ── Gate D: Clean Out-of-Box Binary Smoke Test ───────────────────────────────

async function waitForListeningUrl(
  stdout: ReadableStream<Uint8Array>,
  timeoutMs: number,
): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out after ${timeoutMs}ms waiting for server URL. Output: ${buffer.trim()}`);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => {
          timer = setTimeout(() => resolve({ done: true, value: undefined }), remaining);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if (chunk.done) {
        throw new Error(`Server closed stdout before reporting URL. Output: ${buffer.trim()}`);
      }
      if (chunk.value) {
        buffer += decoder.decode(chunk.value, { stream: true });
        const match = buffer.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) return match[0];
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function runGateD(): Promise<GateResult> {
  if (NO_BINARY) {
    return {
      id: "Gate D",
      name: "Clean Out-of-Box Binary Smoke Test",
      status: "SKIP",
      summary: "Skipped via --no-binary",
      details: [],
    };
  }

  const binaryPath = join(ROOT, "native/.generated/caesar-shell-server");
  if (!existsSync(binaryPath)) {
    return {
      id: "Gate D",
      name: "Clean Out-of-Box Binary Smoke Test",
      status: "FAIL",
      summary: "Binary not found at native/.generated/caesar-shell-server (run `bun run build` or pass `--no-binary`)",
      details: [],
    };
  }

  const checks: Array<{ method: "GET" | "POST"; path: string }> = [
    { method: "GET", path: "/" },
    { method: "GET", path: "/api/workspaces/state" },
    { method: "GET", path: "/api/setup/state" },
    { method: "POST", path: "/api/setup/detect" },
    { method: "GET", path: "/api/connectors" },
    { method: "GET", path: "/api/connectors/presets" },
    { method: "GET", path: "/themes/neo-roma/theme.css" },
    { method: "GET", path: "/themes/neutral/theme.css" },
    { method: "GET", path: "/src/slice6-ui.js" },
    { method: "GET", path: "/src/theme-ui.js" },
    { method: "GET", path: "/manifest.webmanifest" },
    { method: "GET", path: "/sw.js" },
  ];

  const tempDataHome = mkdtempSync(join(tmpdir(), "caesar-gate-d-"));
  const proc = Bun.spawn([binaryPath], {
    cwd: tempDataHome,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      XDG_DATA_HOME: tempDataHome,
      HOME: tempDataHome,
      PORT: "0",
      PATH: "",
    },
  });

  const failures: string[] = [];
  try {
    const baseUrl = await waitForListeningUrl(proc.stdout, 10_000);
    for (const check of checks) {
      const url = `${baseUrl}${check.path}`;
      try {
        const res = await fetch(url, {
          method: check.method,
          headers: check.method === "POST" ? { "content-type": "application/json" } : undefined,
          body: check.method === "POST" ? "{}" : undefined,
        });
        if (res.status !== 200) {
          failures.push(`${check.method} ${check.path} -> HTTP ${res.status} (expected 200)`);
        }
      } catch (err) {
        failures.push(`${check.method} ${check.path} -> ${(err as Error).message}`);
      }
    }
  } catch (err) {
    const stderrText = await new Response(proc.stderr).text().catch(() => "");
    failures.push((err as Error).message);
    if (stderrText.trim()) {
      failures.push(`stderr: ${stderrText.trim().slice(0, 400)}`);
    }
  } finally {
    try {
      proc.stdin.end();
    } catch {
      // ignore
    }
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      proc.exited,
      new Promise((resolve) => {
        killTimer = setTimeout(resolve, 2_000);
      }),
    ]);
    if (killTimer) clearTimeout(killTimer);
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
    rmSync(tempDataHome, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    return {
      id: "Gate D",
      name: "Clean Out-of-Box Binary Smoke Test",
      status: "FAIL",
      summary: `${failures.length} smoke check failure(s)`,
      details: failures,
    };
  }

  return {
    id: "Gate D",
    name: "Clean Out-of-Box Binary Smoke Test",
    status: "PASS",
    summary: `All ${checks.length} endpoints returned HTTP 200 with PATH="" and clean XDG_DATA_HOME`,
    details: [],
  };
}

// ── Gate E: Brand Purity Gate ────────────────────────────────────────────────

function runGateE(): GateResult {
  const scanRoots = [
    "core",
    "modules",
    "themes",
    "native/src-tauri/src",
    "packaging",
  ];
  const files = scanRoots.flatMap((rel) =>
    walkFiles(join(ROOT, rel), (p) => isTextFile(p)),
  );

  const forbiddenBrandRegex =
    /\b(?:offgrid|off-grid|off\s+grid|ogad|nexora|agentic-os|agentic-business|jarvis|accordo|omher|oh-my-hermes)\b/i;
  const findings: string[] = [];

  for (const filePath of files) {
    const content = readFileSync(filePath, "utf8");
    if (content.includes("\0")) continue;
    const relPath = relative(ROOT, filePath).replaceAll("\\", "/");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const match = forbiddenBrandRegex.exec(lines[i]);
      if (match) {
        findings.push(`${relPath}:${i + 1} — forbidden brand reference (${match[0]})`);
      }
    }
  }

  if (findings.length > 0) {
    return {
      id: "Gate E",
      name: "Brand Purity Gate",
      status: "FAIL",
      summary: `${findings.length} forbidden brand finding(s) across ${files.length} files`,
      details: findings.slice(0, 30),
    };
  }

  return {
    id: "Gate E",
    name: "Brand Purity Gate",
    status: "PASS",
    summary: `0 forbidden brand references across ${files.length} non-test source files`,
    details: [],
  };
}

// ── Main Runner ──────────────────────────────────────────────────────────────

function printTable(results: GateResult[]): void {
  const idW = Math.max(6, ...results.map((r) => r.id.length));
  const nameW = Math.max(20, ...results.map((r) => r.name.length));
  const statusW = 6;

  const hr = `+${"-".repeat(idW + 2)}+${"-".repeat(nameW + 2)}+${"-".repeat(statusW + 2)}+`;
  console.log("\nCAESAR Release Gates");
  console.log(hr);
  console.log(
    `| ${"Gate".padEnd(idW)} | ${"Check".padEnd(nameW)} | ${"Result".padEnd(statusW)} | Details`,
  );
  console.log(hr);
  for (const r of results) {
    console.log(
      `| ${r.id.padEnd(idW)} | ${r.name.padEnd(nameW)} | ${r.status.padEnd(statusW)} | ${r.summary}`,
    );
  }
  console.log(hr);

  for (const r of results) {
    if (r.details.length > 0) {
      console.log(`\n[${r.status}] ${r.id} — ${r.name}:`);
      for (const line of r.details) {
        console.log(`  - ${line}`);
      }
    }
  }
  console.log("");
}

async function main(): Promise<void> {
  const results: GateResult[] = [];
  results.push(runGateA());
  results.push(runGateB());
  results.push(runGateC());
  results.push(await runGateD());
  results.push(runGateE());

  printTable(results);

  const failed = results.filter((r) => r.status === "FAIL");
  if (failed.length > 0) {
    process.exit(1);
  }
}

await main();
