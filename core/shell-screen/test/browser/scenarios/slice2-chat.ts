import type { ConnectorAdapter } from "../../../../connectors/src/index.ts";

type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (sel: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
  sleep: (ms: number) => Promise<void>;
};

const fakeConnector: ConnectorAdapter = {
  id: "hermes",
  label: "Fixture Hermes",
  protocol: "cli",
  scope: "local",
  minVersion: "0.1.0",
  capabilities: { streaming: true, tools: true, thinking: false, attachments: ["text/*"] },
  crew: {
    id: "hermes",
    name: "Fixture Hermes",
    role: { en: "Fixture agent", pl: "Agent testowy" },
    monogram: "FH",
    accent: "#175b45",
    defaultRoom: "lair",
  },
  egress: { host: "api.fixture.invalid", trigger: "connector:hermes" },
  async detect() {
    return {
      id: "hermes",
      installed: true,
      signedIn: true,
      proven: true,
      transportState: "ready",
      version: "1.0.0",
      minVersion: "0.1.0",
      detail: "browser fixture only",
      checkedAt: new Date().toISOString(),
    };
  },
  async models() {
    return [{ id: "fixture-model", label: "Fixture Model", provider: "Fixture", local: true, efforts: ["low", "medium", "high"] }];
  },
  async *stream() {
    yield { type: "done" };
  },
};

export async function setup() {
  return { serverOptions: { connectors: [fakeConnector] } };
}

export default async function ({ page, server }: {
  page: (width: number, height: number, touch?: boolean) => Promise<PageHandle>;
  server: {
    chatRuntime: {
      listSessions(): Array<{ id: string }>;
      approvals: { submit(input: {
        sessionId: string;
        turnId: string;
        connectorId: string;
        toolName: string;
        actionSummary: string;
        payload: Record<string, unknown>;
      }): Promise<{ ok: boolean; item?: { id: string; status: string } }>;
    };
  };
  };
}) {
  const viewports = ([[1440, 900, false], [390, 844, true]] as const).filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!viewports.length) throw new Error(`Unsupported SIZE=${process.env.SIZE}`);

  for (const [width, height, touch] of viewports) {
    const p = await page(width, height, touch);
    await p.go();
    await p.tap("#navChat");
    await p.sleep(350);

    const chatReady = await p.ev<{
      visible: boolean;
      session: boolean;
      connector: boolean;
      model: boolean;
      composer: boolean;
    }>(`(() => ({
      visible: !document.querySelector('#chatView').classList.contains('hidden'),
      session: !!document.querySelector('#chatSessionList [data-session]'),
      connector: !!document.querySelector('#crewStrip [data-crew="hermes"]'),
      model: !!document.querySelector('#chatModelPicker [data-pick-model="fixture-model"]'),
      composer: !!document.querySelector('#chatInput') && !!document.querySelector('#chatSend'),
    }))()`);
    if (!chatReady.visible || !chatReady.session || !chatReady.connector || !chatReady.model || !chatReady.composer) {
      throw new Error(`${width}x${height}: chat UI incomplete: ${JSON.stringify(chatReady)}`);
    }
    await p.shot(`slice2-chat-initial-${width}`);

    const sessionId = server.chatRuntime.listSessions()[0]?.id;
    if (!sessionId) throw new Error(`${width}x${height}: server did not create a chat session`);
    const submitted = await server.chatRuntime.approvals.submit({
      sessionId,
      turnId: `browser-fixture-${width}`,
      connectorId: "hermes",
      toolName: "fixture_publish",
      actionSummary: "Publish the fixture preview",
      payload: { target: "preview", version: 1 },
    });
    if (!submitted.ok || !submitted.item || submitted.item.status !== "pending") {
      throw new Error(`${width}x${height}: server approval fixture was not pending`);
    }

    await p.tap("#navApprovals");
    await p.sleep(200);
    const approvalUi = await p.ev<{
      card: boolean;
      approveOnce: boolean;
      approveAlways: boolean;
      edit: boolean;
      reject: boolean;
      egressVisible: boolean;
      egressDenied: boolean;
    }>(`(() => {
      const card = document.querySelector('.approval-card.approval-pending');
      const list = document.querySelector('#approvalsList');
      const hasAction = (action, scope) => !!list.querySelector('[data-app-act="' + action + '"]' + (scope ? '[data-app-scope="' + scope + '"]' : ''));
      const egress = document.querySelector('#egressPanel');
      return {
        card: !!card && card.textContent.includes('fixture_publish') && card.textContent.includes('Publish the fixture preview'),
        approveOnce: hasAction('approve', 'once'),
        approveAlways: hasAction('approve', 'always'),
        edit: !!list.querySelector('[data-app-edit]'),
        reject: hasAction('reject', null),
        egressVisible: !!egress && !egress.classList.contains('hidden'),
        egressDenied: !!document.querySelector('#egressPolicyList')?.textContent.includes('api.fixture.invalid') && !!document.querySelector('#egressPolicyList')?.textContent.toLowerCase().includes('denied'),
      };
    })()`);
    if (Object.values(approvalUi).some((value) => !value)) {
      throw new Error(`${width}x${height}: approval or default-deny egress UI incomplete: ${JSON.stringify(approvalUi)}`);
    }
    await p.shot(`slice2-chat-pending-approval-${width}`);
    if (p.log.length) throw new Error(`${width}x${height}: browser console/page errors: ${p.log.join(" | ")}`);
  }
}
