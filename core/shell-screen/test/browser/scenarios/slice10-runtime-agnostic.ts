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
  if (!viewports.length) throw new Error("Unsupported slice10-runtime-agnostic viewport " + process.env.SIZE);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();

    // Ensure clean baseline when multiple viewports run against one server instance
    await p.ev(`(async () => {
      const res = await fetch('/api/connectors');
      const data = await res.json();
      const connectors = Array.isArray(data.connectors) ? data.connectors : [];
      const hermes = connectors.find((c) => c.id === 'hermes');
      if (hermes && !hermes.enabled) {
        await fetch('/api/connectors/hermes/enabled', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: true }),
        });
      }
      if (connectors.some((c) => c.id === 'openbot' && c.custom)) {
        await fetch('/api/connectors/custom/openbot', { method: 'DELETE' });
      }
    })()`);
    await p.go();

    // 1. Open Chat & Agents tab
    await p.tap("#navChat");
    await p.sleep(350);

    const initial = await p.ev<{
      chatVisible: boolean;
      hermesCard: boolean;
      hermesToggle: boolean;
      addBtn: boolean;
      hasHermesCmd: boolean;
    }>(`(() => ({
      chatVisible: !document.querySelector('#chatView').classList.contains('hidden'),
      hermesCard: !!document.querySelector('[data-connector-card="hermes"]'),
      hermesToggle: !!document.querySelector('[data-toggle-connector="hermes"]'),
      addBtn: !!document.querySelector('#addConnectorBtn'),
      hasHermesCmd: !!document.querySelector('#chatCommandPalette [data-cmd="@hermes"]'),
    }))()`);
    if (!initial.chatVisible || !initial.hermesCard || !initial.hermesToggle || !initial.addBtn || !initial.hasHermesCmd) {
      throw new Error(`${width}x${height}: initial chat/connectors state invalid: ${JSON.stringify(initial)}`);
    }

    // 2. Disable hermes and verify disabled state + @hermes removed from command palette
    await p.tap('[data-toggle-connector="hermes"]');
    await p.sleep(300);

    const afterDisable = await p.ev<{
      disabledClass: boolean;
      dataEnabled: string | null;
      hasHermesCmd: boolean;
    }>(`(() => {
      const card = document.querySelector('[data-connector-card="hermes"]');
      return {
        disabledClass: !!card && card.classList.contains('crew-disabled'),
        dataEnabled: card ? card.getAttribute('data-enabled') : null,
        hasHermesCmd: !!document.querySelector('#chatCommandPalette [data-cmd="@hermes"]'),
      };
    })()`);
    if (!afterDisable.disabledClass || afterDisable.dataEnabled !== "false" || afterDisable.hasHermesCmd) {
      throw new Error(`${width}x${height}: disabling hermes failed: ${JSON.stringify(afterDisable)}`);
    }

    // 3. Add custom agent via preset dialog (openbot)
    await p.tap("#addConnectorBtn");
    await p.sleep(250);

    const dialogState = await p.ev<{ open: boolean; hasOpenbotPreset: boolean }>(`(() => ({
      open: !!document.querySelector('#connectorDialog')?.open,
      hasOpenbotPreset: !!document.querySelector('#connectorPresets [data-preset="openbot"]'),
    }))()`);
    if (!dialogState.open || !dialogState.hasOpenbotPreset) {
      throw new Error(`${width}x${height}: add connector dialog/presets did not open: ${JSON.stringify(dialogState)}`);
    }

    await p.tap('#connectorPresets [data-preset="openbot"]');
    await p.sleep(100);
    await p.tap("#saveConnectorBtn");
    await p.sleep(350);

    const afterAdd = await p.ev<{
      dialogClosed: boolean;
      openbotCard: boolean;
      openbotCmd: boolean;
      setPrimaryBtn: boolean;
    }>(`(() => ({
      dialogClosed: !document.querySelector('#connectorDialog')?.open,
      openbotCard: !!document.querySelector('#crewStrip [data-connector-card="openbot"]'),
      openbotCmd: !!document.querySelector('#chatCommandPalette [data-cmd="@openbot"]'),
      setPrimaryBtn: !!document.querySelector('[data-set-primary="openbot"]'),
    }))()`);
    if (!afterAdd.dialogClosed || !afterAdd.openbotCard || !afterAdd.openbotCmd || !afterAdd.setPrimaryBtn) {
      throw new Error(`${width}x${height}: adding openbot failed: ${JSON.stringify(afterAdd)}`);
    }

    // 4. Set openbot as Primary Engine
    await p.tap('[data-set-primary="openbot"]');
    await p.sleep(300);

    const afterPrimary = await p.ev<{ hasPrimaryBadge: boolean }>(`(() => ({
      hasPrimaryBadge: !!document.querySelector('[data-connector-card="openbot"] .primary-badge'),
    }))()`);
    if (!afterPrimary.hasPrimaryBadge) {
      throw new Error(`${width}x${height}: openbot did not receive Primary badge: ${JSON.stringify(afterPrimary)}`);
    }
    await p.shot(`slice10-runtime-agnostic-${width}`);

    // 5. Full page reload -> verify Primary badge and disabled hermes persist
    await p.go();
    await p.tap("#navChat");
    await p.sleep(350);

    const afterReload = await p.ev<{
      openbotCard: boolean;
      openbotPrimary: boolean;
      hermesStillDisabled: boolean;
      hasHermesCmd: boolean;
      hasOpenbotCmd: boolean;
    }>(`(() => {
      const hermesCard = document.querySelector('[data-connector-card="hermes"]');
      return {
        openbotCard: !!document.querySelector('#crewStrip [data-connector-card="openbot"]'),
        openbotPrimary: !!document.querySelector('[data-connector-card="openbot"] .primary-badge'),
        hermesStillDisabled: !!hermesCard && hermesCard.classList.contains('crew-disabled'),
        hasHermesCmd: !!document.querySelector('#chatCommandPalette [data-cmd="@hermes"]'),
        hasOpenbotCmd: !!document.querySelector('#chatCommandPalette [data-cmd="@openbot"]'),
      };
    })()`);
    if (
      !afterReload.openbotCard
      || !afterReload.openbotPrimary
      || !afterReload.hermesStillDisabled
      || afterReload.hasHermesCmd
      || !afterReload.hasOpenbotCmd
    ) {
      throw new Error(`${width}x${height}: connector config did not persist across reload: ${JSON.stringify(afterReload)}`);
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
