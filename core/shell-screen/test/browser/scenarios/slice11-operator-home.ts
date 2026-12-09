type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (selector: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
  sleep: (ms: number) => Promise<void>;
};

export default async function ({ page }: {
  page: (width: number, height: number, touch?: boolean) => Promise<PageHandle>;
}) {
  const viewports = ([[1440, 900, false], [390, 844, true]] as const).filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!viewports.length) throw new Error("Unsupported slice11-operator-home viewport " + process.env.SIZE);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();

    // Clean baseline for idempotent multi-viewport runs
    await p.ev(`(async () => {
      const jobsRes = await fetch('/api/harness/jobs');
      const jobsData = await jobsRes.json();
      for (const j of (jobsData.jobs || [])) {
        if (j.name === 'E2E Daily Brief') {
          await fetch('/api/harness/jobs/' + encodeURIComponent(j.id), { method: 'DELETE' });
        }
      }
      const mcpRes = await fetch('/api/mcp/servers');
      const mcpData = await mcpRes.json();
      if ((mcpData.servers || []).some((s) => s.id === 'e2e-docs-mcp')) {
        await fetch('/api/mcp/servers/e2e-docs-mcp', { method: 'DELETE' });
      }
    })()`);
    await p.go();

    // 1. Open Desk
    await p.tap("#navDesk");
    await p.sleep(300);

    // 2. Skill Vault: verify seeded skills and route an intent
    await p.tap("#deskTabVault");
    await p.sleep(300);

    const vaultInit = await p.ev<{
      paneVisible: boolean;
      hasVerification: boolean;
      hasUiCraft: boolean;
      hasBrief: boolean;
    }>(`(() => ({
      paneVisible: !document.querySelector('#deskVaultPane').classList.contains('hidden'),
      hasVerification: !!document.querySelector('[data-vault-skill="caesar-verification"]'),
      hasUiCraft: !!document.querySelector('[data-vault-skill="caesar-ui-craft"]'),
      hasBrief: !!document.querySelector('[data-vault-skill="caesar-brief"]'),
    }))()`);
    if (!vaultInit.paneVisible || !vaultInit.hasVerification || !vaultInit.hasUiCraft || !vaultInit.hasBrief) {
      throw new Error(`${width}x${height}: Skill Vault initial state invalid: ${JSON.stringify(vaultInit)}`);
    }

    await p.ev(`(() => {
      const intent = document.querySelector('#vaultRouteIntent');
      const session = document.querySelector('#vaultRouteSession');
      intent.value = 'verify security audit gates';
      session.value = 'e2e-vault-session-${width}';
    })()`);
    await p.tap("#vaultRouteBtn");
    await p.sleep(250);

    const routeFirst = await p.ev<{ matched: boolean }>(`(() => ({
      matched: !!document.querySelector('#vaultRouteOutput [data-vault-matched="caesar-verification"]'),
    }))()`);
    if (!routeFirst.matched) {
      throw new Error(`${width}x${height}: Skill Vault did not match caesar-verification`);
    }

    // Route again in same session to verify loop protection
    await p.tap("#vaultRouteBtn");
    await p.sleep(250);

    const routeSecond = await p.ev<{ skipped: boolean }>(`(() => ({
      skipped: !!document.querySelector('#vaultRouteOutput [data-vault-skipped="true"]'),
    }))()`);
    if (!routeSecond.skipped) {
      throw new Error(`${width}x${height}: Skill Vault loop protection skippedAlreadyLoaded not shown`);
    }

    // 3. Automations: create a job and see it listed
    await p.tap("#deskTabJobs");
    await p.sleep(300);

    await p.ev(`(() => {
      document.querySelector('#jobName').value = 'E2E Daily Brief';
      document.querySelector('#jobSchedule').value = 'daily 08:00';
      document.querySelector('#jobIntervalMs').value = '86400000';
      document.querySelector('#jobPrompt').value = 'Summarize workspace status and pending approvals.';
    })()`);
    await p.tap("#jobCreateSubmit");
    await p.sleep(350);

    const jobListed = await p.ev<boolean>(`(() => {
      const el = document.querySelector('#jobsListContent');
      return !!el && el.textContent.includes('E2E Daily Brief');
    })()`);
    if (!jobListed) {
      throw new Error(`${width}x${height}: Created automation job not listed`);
    }

    // 4. MCP Servers: add an HTTP MCP server and see it listed
    await p.tap("#deskTabMcp");
    await p.sleep(300);

    await p.ev(`(() => {
      document.querySelector('#mcpId').value = 'e2e-docs-mcp';
      document.querySelector('#mcpName').value = 'Docs MCP';
      const tr = document.querySelector('#mcpTransport');
      tr.value = 'http';
      tr.dispatchEvent(new Event('change'));
      document.querySelector('#mcpUrl').value = 'https://mcp.example.com/rpc';
      document.querySelector('#mcpEnvKeys').value = 'DOCS_MCP_TOKEN';
    })()`);
    await p.tap("#mcpAddSubmit");
    await p.sleep(350);

    const mcpListed = await p.ev<boolean>(`(() => !!document.querySelector('#mcpListContent [data-mcp-card="e2e-docs-mcp"]'))()`);
    if (!mcpListed) {
      throw new Error(`${width}x${height}: Added HTTP MCP server not listed`);
    }
    await p.shot(`slice11-operator-home-${width}`);

    // 5. Command Palette (Ctrl+K) & Waiting Inbox (#inboxToggle)
    await p.ev(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
    })()`);
    await p.sleep(200);

    const paletteOpen = await p.ev<boolean>(`(() => !!document.querySelector('#commandPaletteDialog')?.open)()`);
    if (!paletteOpen) {
      throw new Error(`${width}x${height}: Command Palette did not open on Ctrl+K`);
    }
    await p.tap("#closeCommandPalette");
    await p.sleep(150);

    await p.tap("#inboxToggle");
    await p.sleep(250);

    const inboxVisible = await p.ev<boolean>(`(() => !document.querySelector('#inboxMenu').classList.contains('hidden'))()`);
    if (!inboxVisible) {
      throw new Error(`${width}x${height}: Waiting Inbox menu did not open`);
    }

    // 6. Zero horizontal overflow & zero console/page errors
    const overflow = await p.ev<number>("document.documentElement.scrollWidth - window.innerWidth");
    if (overflow > 2) {
      throw new Error(`${width}x${height}: horizontal overflow detected: ${overflow}px`);
    }
    if (p.log.length) {
      throw new Error(`${width}x${height}: browser console/page errors: ${p.log.join(" | ")}`);
    }
  }
}
