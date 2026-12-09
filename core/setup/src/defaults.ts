import type { SetupMode } from "./detect.ts";

export interface SetupDefaults {
  mode: SetupMode;
  displayName: string;
  syncEnabled: boolean;
  externalEgress: "deny";
  preferredConnector: string | null;
  requireExplicitConnectorSelection: boolean;
  note: string;
}

/** Safe first-run choices. Network egress stays denied until the separate owner policy enables it. */
export function defaultsFor(mode: SetupMode): SetupDefaults {
  switch (mode) {
    case "local":
      return {
        mode,
        displayName: "Local",
        syncEnabled: true,
        externalEgress: "deny",
        preferredConnector: "hermes",
        requireExplicitConnectorSelection: true,
        note: "Local setup. External connector calls remain blocked until explicitly enabled.",
      };
    case "vps":
      return {
        mode,
        displayName: "VPS",
        syncEnabled: true,
        externalEgress: "deny",
        preferredConnector: "codex",
        requireExplicitConnectorSelection: true,
        note: "VPS setup. Configure owner access before enabling external connectors.",
      };
    case "offline":
      return {
        mode,
        displayName: "Offline",
        syncEnabled: false,
        externalEgress: "deny",
        preferredConnector: "hermes",
        requireExplicitConnectorSelection: true,
        note: "Offline setup. Sync and external connector calls are disabled.",
      };
  }
}
