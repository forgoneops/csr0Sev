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
  if (!viewports.length) throw new Error("Unsupported slice12-operations viewport " + process.env.SIZE);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();

    // Reset monthly budget to null for clean baseline
    await p.ev(`(async () => {
      await fetch('/api/operations/spend/budget', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ monthlyBudgetUsd: null }),
      });
    })()`);
    await p.go();

    // 1. Open Operations tab
    await p.tap("#navOperations");
    await p.sleep(450);

    // 2. Verify core panels render cleanly via live summary/SSE
    const initState = await p.ev<{
      viewVisible: boolean;
      hasWaitingBar: boolean;
      hasSpendBar: boolean;
      laneCount: number;
      hasCrewList: boolean;
      spendTodayText: string;
    }>(`(() => ({
      viewVisible: !document.querySelector('#operationsView').classList.contains('hidden'),
      hasWaitingBar: (document.querySelector('#opsWaitingBar')?.textContent || '').trim().length > 0,
      hasSpendBar: (document.querySelector('#opsSpendBar')?.textContent || '').trim().length > 0,
      laneCount: document.querySelectorAll('#opsWorkGrid [data-ops-lane]').length,
      hasCrewList: (document.querySelector('#opsCrewList')?.textContent || '').trim().length > 0,
      spendTodayText: document.querySelector('#opsSpendToday')?.textContent || '',
    }))()`);

    if (
      !initState.viewVisible ||
      !initState.hasWaitingBar ||
      !initState.hasSpendBar ||
      initState.laneCount !== 4 ||
      !initState.hasCrewList ||
      !initState.spendTodayText.includes("$")
    ) {
      throw new Error(`${width}x${height}: Operations initial render invalid: ${JSON.stringify(initState)}`);
    }

    // 3. Test work filter buttons
    await p.tap("#opsFilterMissions");
    await p.sleep(100);
    await p.tap("#opsFilterOrders");
    await p.sleep(100);
    await p.tap("#opsFilterAll");
    await p.sleep(100);

    // 4. Set a monthly budget via the UI and verify it persists across reload
    await p.ev(`(() => {
      const input = document.querySelector('#opsBudgetInput');
      input.value = '75';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await p.tap("#opsBudgetSave");
    await p.sleep(350);

    const afterSave = await p.ev<{ inputVal: string; spendBarText: string }>(`(() => ({
      inputVal: document.querySelector('#opsBudgetInput')?.value || '',
      spendBarText: document.querySelector('#opsSpendBar')?.textContent || '',
    }))()`);
    if (afterSave.inputVal !== "75" || !afterSave.spendBarText.includes("75.00")) {
      throw new Error(`${width}x${height}: Monthly budget did not update in UI: ${JSON.stringify(afterSave)}`);
    }

    // Reload and reopen Operations to verify persistence
    await p.go();
    await p.tap("#navOperations");
    await p.sleep(450);

    const persisted = await p.ev<{ inputVal: string; spendBarText: string }>(`(() => ({
      inputVal: document.querySelector('#opsBudgetInput')?.value || '',
      spendBarText: document.querySelector('#opsSpendBar')?.textContent || '',
    }))()`);
    if (persisted.inputVal !== "75" || !persisted.spendBarText.includes("75.00")) {
      throw new Error(`${width}x${height}: Monthly budget did not persist after reload: ${JSON.stringify(persisted)}`);
    }

    await p.shot(`slice12-operations-${width}`);

    // 5. Zero horizontal overflow & zero console/page errors
    const overflow = await p.ev<number>("document.documentElement.scrollWidth - window.innerWidth");
    if (overflow > 2) {
      throw new Error(`${width}x${height}: horizontal overflow detected: ${overflow}px`);
    }
    if (p.log.length) {
      throw new Error(`${width}x${height}: browser console/page errors: ${p.log.join(" | ")}`);
    }
  }
}
