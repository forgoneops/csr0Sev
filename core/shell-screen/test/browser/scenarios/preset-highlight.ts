type Device = "desktop" | "tablet" | "phone";
type Preset = "s" | "m" | "l";

type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (sel: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  log: string[];
};

type TileSnapshot = {
  id: string;
  present: boolean;
  buttons: string[];
  selected: string[];
};

const EXPECTED_PRESETS: ReadonlyArray<readonly [string, Preset]> = [
  ["sample-agenda", "s"],
  ["sample-notes", "m"],
  ["sample-focus", "l"],
];

const DEVICES: readonly Device[] = ["desktop", "tablet", "phone"];

const VIEWPORTS: ReadonlyArray<readonly [number, number, boolean]> = [
  [1440, 900, false],
  [390, 844, true],
];

export async function setup() {
  const desktopAndTablet = [
    { id: "sample-agenda", x: 0, y: 0, w: 4, h: 2 },
    { id: "sample-notes", x: 4, y: 0, w: 4, h: 3 },
    { id: "sample-focus", x: 0, y: 4, w: 8, h: 4 },
  ];
  const phone = [
    { id: "sample-agenda", x: 0, y: 0, w: 1, h: 2 },
    { id: "sample-notes", x: 0, y: 2, w: 2, h: 2 },
    { id: "sample-focus", x: 0, y: 4, w: 2, h: 4 },
  ];
  return {
    state: {
      version: 7,
      active: "main",
      boards: [
        {
          id: "main",
          name: "Main",
          layouts: {
            desktop: desktopAndTablet.map((item) => ({ ...item })),
            tablet: desktopAndTablet.map((item) => ({ ...item })),
            phone,
          },
        },
      ],
    },
  };
}

export default async function ({ page }: { page: (w: number, h: number, touch?: boolean) => Promise<PageHandle> }) {
  const selectedViewports = VIEWPORTS.filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!selectedViewports.length) {
    throw new Error(`No supported harness viewport matches SIZE=${process.env.SIZE}`);
  }

  for (const [width, height, touch] of selectedViewports) {
    const p = await page(width, height, touch);
    await p.go();

    await p.tap("#edit");
    const inEditMode = await p.ev<boolean>(
      'Boolean(document.querySelector("#dashboard.edit-mode") && !document.querySelector("#deviceRow")?.classList.contains("hidden"))',
    );
    if (!inEditMode) {
      throw new Error(`Edit layout did not activate at ${width}x${height}`);
    }

    const failures: string[] = [];

    for (const device of DEVICES) {
      await p.tap(`[data-device="${device}"]`);
      const deviceActive = await p.ev<boolean>(
        `Boolean(document.querySelector('[data-device="${device}"]')?.classList.contains("active"))`,
      );
      if (!deviceActive) {
        failures.push(`${width}x${height} ${device}: preview button [data-device="${device}"] is not active`);
      }

      await p.shot(`preset-highlight-${width}-${device}`);

      const idsJson = JSON.stringify(EXPECTED_PRESETS.map(([id]) => id));
      const tiles = await p.ev<TileSnapshot[]>(
        `(() => {
          const ids = ${idsJson};
          return ids.map((id) => {
            const tile = document.querySelector('#dashboard [data-id="' + id + '"]');
            if (!tile || !tile.getClientRects().length) {
              return { id, present: false, buttons: [], selected: [] };
            }
            const btns = [...tile.querySelectorAll('[data-size]')].filter((b) => b.getClientRects().length);
            return {
              id,
              present: true,
              buttons: btns.map((b) => b.getAttribute("data-size") || ""),
              selected: btns
                .filter((b) => b.classList.contains("selected"))
                .map((b) => b.getAttribute("data-size") || ""),
            };
          });
        })()`,
      );

      for (const [id, expectedPreset] of EXPECTED_PRESETS) {
        const snapshot = tiles.find((t) => t.id === id);
        if (!snapshot || !snapshot.present) {
          failures.push(`${width}x${height} ${device}: missing rendered tile ${id}`);
          continue;
        }
        if (snapshot.buttons.join(",") !== "s,m,l") {
          failures.push(
            `${width}x${height} ${device} ${id}: expected visible [data-size] buttons s,m,l, got ${snapshot.buttons.join(",") || "(none)"}`,
          );
          continue;
        }
        if (snapshot.selected.length !== 1 || snapshot.selected[0] !== expectedPreset) {
          failures.push(
            `${width}x${height} ${device} ${id}: expected sole selected preset "${expectedPreset}", got [${snapshot.selected.join(", ")}]`,
          );
        }
      }
    }

    if (p.log.length) {
      failures.push(`${width}x${height}: browser console/page errors: ${p.log.join(" | ")}`);
    }

    if (failures.length) {
      throw new Error(`Preset highlight check failed at ${width}x${height}:\n${failures.join("\n")}`);
    }
  }
}
