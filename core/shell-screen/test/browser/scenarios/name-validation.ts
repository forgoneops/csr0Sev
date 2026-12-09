type Language = "en" | "pl";

type PageHandle = {
  ev: <T = unknown>(code: string) => Promise<T>;
  tap: (sel: string, text?: string) => Promise<void>;
  shot: (name: string) => Promise<void>;
  go: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  log: string[];
  reqs: string[];
};

type StateSnapshot = {
  state: {
    version: number;
    active: string;
    boards: { id: string; name: string }[];
  };
};

const VIEWPORTS: ReadonlyArray<readonly [number, number, boolean]> = [
  [1440, 900, false],
  [390, 844, true],
];

const EXPECTED_MESSAGES: Record<Language, { empty: string; tooLong: string }> = {
  en: {
    empty: "Enter a workspace name.",
    tooLong: "Use 40 characters or fewer.",
  },
  pl: {
    empty: "Wpisz nazwę obszaru.",
    tooLong: "Użyj maksymalnie 40 znaków.",
  },
};

export async function setup() {
  return {
    state: {
      version: 0,
      active: "main",
      boards: [
        {
          id: "main",
          name: "Main",
          layouts: { desktop: [], tablet: [], phone: [] },
        },
      ],
    },
  };
}

async function fetchState(p: PageHandle): Promise<StateSnapshot["state"]> {
  return p.ev<StateSnapshot["state"]>(
    'fetch("/api/workspaces/state").then(r => r.json()).then(j => j.state)',
  );
}

async function setBoardNameInput(p: PageHandle, value: string): Promise<void> {
  await p.ev<boolean>(
    `(() => {
      const input = document.querySelector("#boardName");
      if (!(input instanceof HTMLInputElement)) throw new Error("#boardName input is missing");
      input.focus();
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`,
  );
}

export default async function ({
  page,
}: {
  page: (w: number, h: number, touch?: boolean) => Promise<PageHandle>;
}) {
  const selectedViewports = VIEWPORTS.filter(
    ([width]) => !process.env.SIZE || String(width) === process.env.SIZE,
  );
  if (!selectedViewports.length) {
    throw new Error(`No supported harness viewport matches SIZE=${process.env.SIZE}`);
  }

  for (const [width, height, touch] of selectedViewports) {
    const p = await page(width, height, touch);
    await p.go();

    const failures: string[] = [];

    const initialTitle = await p.ev<string>(
      '(document.querySelector("#boardTitle")?.textContent || "").trim()',
    );
    if (initialTitle !== "Main") {
      failures.push(`${width}x${height}: expected initial title "Main", got ${JSON.stringify(initialTitle)}`);
    }

    for (const lang of ["en", "pl"] as const) {
      if (lang === "pl") {
        await p.tap("#language");
        const docLang = await p.ev<string>("document.documentElement.lang");
        if (docLang !== "pl") {
          failures.push(`${width}x${height} pl: expected documentElement.lang "pl", got ${JSON.stringify(docLang)}`);
        }
      }

      const cases: ReadonlyArray<readonly [string, string, string]> = [
        ["empty", "", EXPECTED_MESSAGES[lang].empty],
        ["41-char", "a".repeat(41), EXPECTED_MESSAGES[lang].tooLong],
      ];

      for (const [label, inputValue, expectedError] of cases) {
        await p.tap("#manage");
        await p.tap("#workspaceMenu [data-action=rename]");
        const dialogOpen = await p.ev<boolean>('Boolean(document.querySelector("#dialog")?.open)');
        if (!dialogOpen) {
          failures.push(`${width}x${height} ${lang} ${label}: rename dialog did not open`);
          continue;
        }

        const beforeReqs = p.reqs.length;
        await setBoardNameInput(p, inputValue);
        await p.tap('#dialogActions button[type="submit"]');
        await p.sleep(200);

        const stillOpen = await p.ev<boolean>('Boolean(document.querySelector("#dialog")?.open)');
        const errorText = await p.ev<string>(
          '(document.querySelector("#dialogError")?.textContent || "").trim()',
        );
        const titleText = await p.ev<string>(
          '(document.querySelector("#boardTitle")?.textContent || "").trim()',
        );
        const saved = await fetchState(p);
        const committedMain = saved.boards.find((b) => b.id === "main")?.name ?? "";

        if (!stillOpen) {
          failures.push(`${width}x${height} ${lang} ${label}: rename dialog closed on invalid input`);
        }
        if (errorText !== expectedError) {
          failures.push(
            `${width}x${height} ${lang} ${label}: expected error ${JSON.stringify(expectedError)}, got ${JSON.stringify(errorText)}`,
          );
        }
        if (p.reqs.length !== beforeReqs) {
          failures.push(
            `${width}x${height} ${lang} ${label}: expected 0 POST requests, observed ${p.reqs.length - beforeReqs}`,
          );
        }
        if (titleText !== "Main") {
          failures.push(
            `${width}x${height} ${lang} ${label}: expected #boardTitle "Main", got ${JSON.stringify(titleText)}`,
          );
        }
        if (committedMain !== "Main") {
          failures.push(
            `${width}x${height} ${lang} ${label}: expected committed main name "Main", got ${JSON.stringify(committedMain)}`,
          );
        }

        if (stillOpen && errorText === expectedError) {
          await p.shot(`name-validation-${width}-${lang}-${label}`);
        }

        if (stillOpen) {
          await p.tap('#dialogActions button[value="cancel"]');
          await p.sleep(150);
        }
      }
    }

    // Verify blank create still yields default "Workspace 2".
    const beforeCreateReqs = p.reqs.length;
    await p.tap("#newBoard");
    const createOpen = await p.ev<boolean>('Boolean(document.querySelector("#dialog")?.open)');
    if (!createOpen) {
      failures.push(`${width}x${height}: create dialog did not open`);
    } else {
      await setBoardNameInput(p, "");
      await p.tap('#dialogActions button[type="submit"]');
      await p.sleep(400);

      const createdTitle = await p.ev<string>(
        '(document.querySelector("#boardTitle")?.textContent || "").trim()',
      );
      const afterCreate = await fetchState(p);
      const activeBoard = afterCreate.boards.find((b) => b.id === afterCreate.active);

      if (p.reqs.length !== beforeCreateReqs + 1) {
        failures.push(
          `${width}x${height} blank-create: expected 1 POST request, observed ${p.reqs.length - beforeCreateReqs}`,
        );
      }
      if (createdTitle !== "Workspace 2") {
        failures.push(
          `${width}x${height} blank-create: expected #boardTitle "Workspace 2", got ${JSON.stringify(createdTitle)}`,
        );
      }
      if (!activeBoard || activeBoard.name !== "Workspace 2") {
        failures.push(
          `${width}x${height} blank-create: expected committed active board "Workspace 2", got ${JSON.stringify(activeBoard?.name ?? null)}`,
        );
      }

      // Clean up Workspace 2 via visible controls so subsequent viewports start from Main.
      if (activeBoard && activeBoard.id !== "main") {
        await p.tap("#manage");
        await p.tap("#workspaceMenu [data-action=delete]");
        await p.tap('#dialogActions button[type="submit"]');
        await p.sleep(400);
        const restoredTitle = await p.ev<string>(
          '(document.querySelector("#boardTitle")?.textContent || "").trim()',
        );
        if (restoredTitle !== "Main") {
          failures.push(
            `${width}x${height} cleanup: expected restored title "Main", got ${JSON.stringify(restoredTitle)}`,
          );
        }
      }
    }

    if (p.log.length) {
      failures.push(`${width}x${height}: browser console/page errors: ${p.log.join(" | ")}`);
    }

    if (failures.length) {
      throw new Error(`Name validation scenario failed at ${width}x${height}:\n${failures.join("\n")}`);
    }
  }
}
