import type { BackupPreview, BuildStamp, UpdateReceipt } from "../../updater/src/types.ts";
import type { UpdaterService } from "../../updater/src/updater.ts";

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });
const fail = (status: number, error: string) => json({ ok: false, error }, status);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type UpdaterStatus = {
  stamp: BuildStamp;
  receipts: UpdateReceipt[];
  latestReceipt: UpdateReceipt | null;
};

/** Local, owner-only read/restore surface. It never accepts release bytes or exposes archive contents. */
export function createUpdaterApi(
  updater: UpdaterService | null | undefined,
  authorize: (request: Request) => boolean | Promise<boolean> = request => {
    const role = request.headers.get("x-caesar-role")?.trim().toLowerCase();
    const auth = request.headers.get("authorization")?.trim().toLowerCase() ?? "";
    return role !== "agent" && !auth.startsWith("bearer agent-") && !auth.startsWith("agent ");
  },
) {
  return async function updaterApi(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/updater/")) return null;
    if (!(await authorize(request))) return fail(403, "owner_only");
    if (!updater) return fail(503, "updater_unavailable");

    try {
      if (request.method === "GET" && url.pathname === "/api/updater/status") {
        const [stamp, receipts] = await Promise.all([updater.readBuildStamp(), updater.listReceipts()]);
        const view: UpdaterStatus = { stamp, receipts: receipts.slice(0, 10), latestReceipt: receipts[0] ?? null };
        return json({ ok: true, ...view });
      }

      const previewMatch = /^\/api\/updater\/backups\/([^/]+)\/preview$/.exec(url.pathname);
      if (request.method === "GET" && previewMatch) {
        const id = decodeURIComponent(previewMatch[1]!);
        if (!UUID.test(id)) return fail(404, "backup_not_found");
        const [stamp, receipts] = await Promise.all([updater.readBuildStamp(), updater.listReceipts()]);
        const referenced = stamp.backupId === id || receipts.some(receipt => receipt.backupId === id);
        if (!referenced) return fail(404, "backup_not_found");
        const preview: BackupPreview = await updater.backups.previewBackup(updater.backups.archivePathFor(id));
        return json({ ok: true, preview });
      }

      if (request.method === "POST" && url.pathname === "/api/updater/recover") {
        const result = await updater.recoverInterruptedUpdate();
        return json({ ok: true, ...result });
      }
      if (request.method !== "GET" && request.method !== "POST") return fail(405, "method_not_allowed");
      return fail(404, "not_found");
    } catch {
      return fail(500, "updater_failed");
    }
  };
}
