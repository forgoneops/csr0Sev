import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShellServer } from "../../core/shell-screen/src/index.ts";

let cleanDir = "";
let server: Awaited<ReturnType<typeof createShellServer>> | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
  if (cleanDir) await rm(cleanDir, { recursive: true, force: true });
  cleanDir = "";
});

test("shell starts from a fresh data directory and serves its first page and state API", async () => {
  cleanDir = await mkdtemp(join(tmpdir(), "caesar-slice9-fresh-"));
  server = await createShellServer({
    stateFile: join(cleanDir, "workspaces.json"),
    chatStateFile: join(cleanDir, "chat-state.json"),
    routingFile: join(cleanDir, "routing.json"),
    egressPolicyFile: join(cleanDir, "egress-policy.json"),
    secretsFile: join(cleanDir, "secrets.json"),
    setupStateFile: join(cleanDir, "setup.json"),
    skillsDir: join(cleanDir, "skills"),
    omarchyConfigRoot: join(cleanDir, "omarchy"),
    brainDir: join(cleanDir, "brain"),
    secretsKeyring: false,
    host: "127.0.0.1",
    port: 0,
  });

  const base = `http://127.0.0.1:${server.port}`;
  const page = await fetch(`${base}/`);
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain("CAESAR");
  expect(html).toContain('/src/theme-ui.js');
  expect(html).toContain('id="themeStylesheet"');

  const neoRomaCss = await fetch(`${base}/themes/neo-roma/theme.css`);
  expect(neoRomaCss.status).toBe(200);
  expect(neoRomaCss.headers.get("content-type")).toContain("text/css");
  expect(await neoRomaCss.text()).toContain(':root[data-theme="neo-roma"]');

  const neutralCss = await fetch(`${base}/themes/neutral/theme.css`);
  expect(neutralCss.status).toBe(200);
  expect(neutralCss.headers.get("content-type")).toContain("text/css");
  expect(await neutralCss.text()).toContain(':root[data-theme="neutral"]');

  const themeUiJs = await fetch(`${base}/src/theme-ui.js`);
  expect(themeUiJs.status).toBe(200);
  expect(themeUiJs.headers.get("content-type")).toContain("text/javascript");
  expect(await themeUiJs.text()).toContain("caesar.theme");

  const state = await fetch(`${base}/api/workspaces/state`);
  expect(state.status).toBe(200);
  expect(await state.json()).toMatchObject({ ok: true, state: { version: 0 } });
});

test("shell serves theme stylesheets and theme-ui.js from embeddedFiles", async () => {
  cleanDir = await mkdtemp(join(tmpdir(), "caesar-slice9-embedded-"));
  server = await createShellServer(
    {
      stateFile: join(cleanDir, "workspaces.json"),
      secretsKeyring: false,
      host: "127.0.0.1",
      port: 0,
    },
    {
      "/themes/neo-roma/theme.css": "/* embedded neo-roma */",
      "/themes/neutral/theme.css": "/* embedded neutral */",
      "/src/theme-ui.js": "console.log('embedded-theme-ui');",
    },
  );
  const base = `http://127.0.0.1:${server.port}`;
  expect(await (await fetch(`${base}/themes/neo-roma/theme.css`)).text()).toBe("/* embedded neo-roma */");
  expect(await (await fetch(`${base}/themes/neutral/theme.css`)).text()).toBe("/* embedded neutral */");
  expect(await (await fetch(`${base}/src/theme-ui.js`)).text()).toBe("console.log('embedded-theme-ui');");
});
