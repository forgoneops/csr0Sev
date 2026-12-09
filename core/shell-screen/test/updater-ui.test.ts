import { describe, expect, test } from "bun:test";
import { renderBackupPreview, updaterReceiptText, updaterUiText } from "../src/updater-ui.ts";
import type { BackupPreview, UpdateReceipt } from "../../updater/src/types.ts";

describe("owner updater UI", () => {
  test("shows localized receipt outcome and safe backup preview details", () => {
    const receipt = { outcome: "rolled_back" } as UpdateReceipt;
    expect(updaterReceiptText(receipt, "en")).toBe("Update rolled back");
    expect(updaterReceiptText(receipt, "pl")).toBe("Aktualizacja cofnięta");
    const preview: BackupPreview = {
      id: "backup-id",
      label: "pre-update",
      createdAt: "2026-12-07T00:00:00.000Z",
      totalFiles: 1,
      totalBytes: 8,
      categories: { settings: 0, notes: 0, memory: 0, runtime: 1 },
      entries: [{ path: "<img src=x onerror=alert(1)>", category: "runtime", sizeBytes: 8, sha256: "a".repeat(64) }],
    };
    const html = renderBackupPreview(preview, "en");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("1 files · 8 bytes");
  });

  test("provides owner-facing build and recovery copy in both supported languages", () => {
    expect(updaterUiText("en", "buildLabel")).toBe("CURRENT BUILD");
    expect(updaterUiText("pl", "buildLabel")).toBe("BIEŻĄCA KOMPILACJA");
    expect(updaterUiText("en", "recovered")).toContain("rolled back");
    expect(updaterUiText("pl", "recovered")).toContain("cofnięto");
  });
});
