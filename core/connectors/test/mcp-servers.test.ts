import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EgressPolicyStore } from "../../egress/src/index.ts";
import {
  McpServerRegistry,
  mcpEgressTrigger,
  validateMcpServerConfig,
  type McpServerConfig,
} from "../src/index.ts";

let tempDir = "";

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

describe("MCP Server Registry", () => {
  describe("validation", () => {
    test("accepts valid stdio and http configs", () => {
      const stdioRes = validateMcpServerConfig({
        id: "github_mcp-1",
        name: "GitHub MCP",
        transport: "stdio",
        command: "/usr/local/bin/github-mcp",
        args: ["--stdio", "--read-only"],
        envKeys: ["GITHUB_TOKEN", "_MCP_DEBUG", "GITHUB_TOKEN"],
        allowedConnectors: ["claude", "codex"],
      });
      expect(stdioRes.ok).toBe(true);
      if (stdioRes.ok) {
        expect(stdioRes.config.envKeys).toEqual(["GITHUB_TOKEN", "_MCP_DEBUG"]);
        expect(stdioRes.config.enabled).toBe(true);
        expect(stdioRes.config.allowedConnectors).toEqual(["claude", "codex"]);
      }

      const httpRes = validateMcpServerConfig({
        id: "linear",
        name: "Linear MCP",
        transport: "http",
        url: "https://mcp.linear.app:8443/sse",
        envKeys: ["LINEAR_API_KEY"],
      });
      expect(httpRes.ok).toBe(true);
      if (httpRes.ok) {
        expect(httpRes.config.url).toBe("https://mcp.linear.app:8443/sse");
        expect(httpRes.config.allowedConnectors).toBe("*");
      }
    });

    test("validates id pattern strictly", () => {
      for (const badId of [
        "",
        "UpperCase",
        "-leading-dash",
        "_leading_underscore",
        "has.dot",
        "has space",
        "a".repeat(65),
      ]) {
        const res = validateMcpServerConfig({
          id: badId,
          name: "Test",
          transport: "stdio",
          command: "npx",
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_id");
      }
    });

    test("rejects invalid transport", () => {
      const res = validateMcpServerConfig({
        id: "bad-transport",
        name: "Bad",
        transport: "websocket",
        url: "https://example.com",
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("invalid_transport");
    });

    test("rejects forbidden shell interpreters, whitespace, and NUL/control bytes in command", () => {
      const forbiddenCommands = [
        "sh",
        "bash",
        "zsh",
        "dash",
        "fish",
        "cmd",
        "cmd.exe",
        "powershell",
        "pwsh",
        "/bin/sh",
        "/usr/bin/bash",
        "/usr/local/bin/ZSH",
        "C:\\Windows\\System32\\cmd.exe",
        "C:\\Program Files\\PowerShell\\7\\pwsh",
        "npx @modelcontextprotocol/server-filesystem",
        " npx",
        "node\u0000evil",
        "node\n--eval",
      ];
      for (const command of forbiddenCommands) {
        const res = validateMcpServerConfig({
          id: "shell-test",
          name: "Shell Test",
          transport: "stdio",
          command,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_command");
      }

      const missingCmd = validateMcpServerConfig({
        id: "missing-cmd",
        name: "Missing",
        transport: "stdio",
      });
      expect(missingCmd.ok).toBe(false);
      if (!missingCmd.ok) expect(missingCmd.code).toBe("missing_command");
    });

    test("rejects non-string or control/NUL byte args", () => {
      for (const badArgs of [
        "not-an-array",
        [123],
        ["--ok", "bad\u0000value"],
        ["--ok", "bad\nvalue"],
        ["\u001b[31mred"],
      ]) {
        const res = validateMcpServerConfig({
          id: "bad-args",
          name: "Bad Args",
          transport: "stdio",
          command: "npx",
          args: badArgs,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_args");
      }
    });

    test("rejects non-http(s) URLs and embedded credentials", () => {
      for (const badUrl of [
        "file:///etc/passwd",
        "ftp://example.com/mcp",
        "ws://example.com/mcp",
        "not-a-url",
        "https://user:secret@mcp.example.com/sse",
        "https://token@mcp.example.com/sse",
        "http://:pass@127.0.0.1:8080/mcp",
      ]) {
        const res = validateMcpServerConfig({
          id: "bad-url",
          name: "Bad URL",
          transport: "http",
          url: badUrl,
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_url");
      }

      const missingUrl = validateMcpServerConfig({
        id: "missing-url",
        name: "Missing URL",
        transport: "http",
      });
      expect(missingUrl.ok).toBe(false);
      if (!missingUrl.ok) expect(missingUrl.code).toBe("missing_url");
    });

    test("rejects raw secrets and malformed names in envKeys", () => {
      for (const badKey of [
        "sk-1234567890abcdefghijklmnop",
        "GITHUB_TOKEN=ghp_secret",
        "123_STARTS_WITH_DIGIT",
        "HAS-DASH",
        "HAS SPACE",
        "",
        "A".repeat(129),
      ]) {
        const res = validateMcpServerConfig({
          id: "bad-env",
          name: "Bad Env",
          transport: "stdio",
          command: "npx",
          envKeys: [badKey],
        });
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe("invalid_env_keys");
      }
    });
  });

  describe("CRUD, filtering, and persistence", () => {
    test("supports add, list, listForConnector, update, setEnabled, and remove", async () => {
      let tick = 1;
      const clock = () => new Date(Date.UTC(2026, 11, 8, 12, 0, tick++));
      const registry = new McpServerRegistry({ clock });

      const fsServer = await registry.add({
        id: "filesystem",
        name: "Filesystem",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"],
        allowedConnectors: ["claude", "codex"],
      });
      expect(fsServer.enabled).toBe(true);
      expect(fsServer.createdAt).toBe(fsServer.updatedAt);

      const docsServer = await registry.add({
        id: "docs-http",
        name: "Docs MCP",
        transport: "http",
        url: "https://docs.example.com/mcp",
        envKeys: ["DOCS_API_KEY"],
      });
      expect(docsServer.allowedConnectors).toBe("*");

      // Duplicate ID rejected
      await expect(
        registry.add({
          id: "filesystem",
          name: "Dup",
          transport: "stdio",
          command: "npx",
        }),
      ).rejects.toThrow("duplicate_id");

      // list() returns deep clones
      const listed = registry.list();
      expect(listed).toHaveLength(2);
      listed[0].name = "Mutated";
      expect(registry.get("filesystem")?.name).toBe("Filesystem");

      // listForConnector filters by allowedConnectors and enabled
      expect(registry.listForConnector("claude").map((s) => s.id)).toEqual(["filesystem", "docs-http"]);
      expect(registry.listForConnector("hermes").map((s) => s.id)).toEqual(["docs-http"]);

      // setEnabled disables and filters out
      const disabled = await registry.setEnabled("filesystem", false);
      expect(disabled?.enabled).toBe(false);
      expect(registry.listForConnector("claude").map((s) => s.id)).toEqual(["docs-http"]);
      expect(await registry.setEnabled("nonexistent", true)).toBeNull();

      // update preserves createdAt and updates updatedAt
      const updated = await registry.update("filesystem", {
        name: "Local Filesystem",
        enabled: true,
        allowedConnectors: "*",
      });
      expect(updated).not.toBeNull();
      expect(updated!.name).toBe("Local Filesystem");
      expect(updated!.createdAt).toBe(fsServer.createdAt);
      expect(updated!.updatedAt).not.toBe(fsServer.updatedAt);
      expect(registry.listForConnector("hermes").map((s) => s.id)).toEqual(["filesystem", "docs-http"]);
      expect(await registry.update("missing", { name: "X" })).toBeNull();

      // remove
      expect(await registry.remove("filesystem")).toBe(true);
      expect(await registry.remove("filesystem")).toBe(false);
      expect(registry.list().map((s) => s.id)).toEqual(["docs-http"]);
    });

    test("persists atomically with 0o600 permissions and recovers cleanly on corrupt JSON", async () => {
      tempDir = await mkdtemp(join(tmpdir(), "caesar-mcp-"));
      const filePath = join(tempDir, "nested", "mcp-servers.json");

      const reg1 = new McpServerRegistry({ filePath });
      expect(await reg1.load()).toEqual([]);

      await reg1.add({
        id: "sqlite",
        name: "SQLite MCP",
        transport: "stdio",
        command: "uvx",
        args: ["mcp-server-sqlite", "--db-path", "data.db"],
        envKeys: ["SQLITE_MODE"],
      });

      const fileStat = await stat(filePath);
      expect(fileStat.mode & 0o777).toBe(0o600);

      const reg2 = new McpServerRegistry({ filePath });
      const loaded = await reg2.load();
      expect(loaded).toHaveLength(1);
      expect(loaded[0].id).toBe("sqlite");
      expect(loaded[0].args).toEqual(["mcp-server-sqlite", "--db-path", "data.db"]);
      expect(loaded[0].envKeys).toEqual(["SQLITE_MODE"]);

      // Corrupt JSON recovers cleanly without throwing
      await writeFile(filePath, "{not valid json!!!", "utf8");
      const reg3 = new McpServerRegistry({ filePath });
      expect(await reg3.load()).toEqual([]);
      expect(reg3.list()).toEqual([]);

      // Partially invalid entries are skipped while valid ones load
      const partial: { version: 1; servers: Array<Partial<McpServerConfig>> } = {
        version: 1,
        servers: [
          {
            id: "good-one",
            name: "Good",
            transport: "http",
            url: "https://good.example.com/mcp",
            enabled: true,
            allowedConnectors: "*",
            createdAt: "2026-12-08T00:00:00.000Z",
            updatedAt: "2026-12-08T00:00:00.000Z",
          },
          {
            id: "bad-shell",
            name: "Bad",
            transport: "stdio",
            command: "bash",
          },
        ],
      };
      await writeFile(filePath, JSON.stringify(partial), "utf8");
      const reg4 = new McpServerRegistry({ filePath });
      const recovered = await reg4.load();
      expect(recovered.map((s) => s.id)).toEqual(["good-one"]);
    });
  });

  describe("egress policy integration", () => {
    test("registers HTTP MCP host under mcp:<id>, revokes old host on URL update, transport switch, and remove", async () => {
      tempDir = await mkdtemp(join(tmpdir(), "caesar-mcp-egress-"));
      const egress = new EgressPolicyStore({ filePath: join(tempDir, "egress.json") });
      await egress.load();

      const registry = new McpServerRegistry({
        filePath: join(tempDir, "mcp.json"),
        egressPolicy: egress,
      });

      // stdio does not register egress
      await registry.add({
        id: "local-stdio",
        name: "Local Stdio",
        transport: "stdio",
        command: "npx",
        args: ["some-mcp"],
      });
      expect(await egress.listTargets()).toEqual([]);

      // http registers host (denied by default)
      await registry.add({
        id: "remote-mcp",
        name: "Remote MCP",
        transport: "http",
        url: "https://mcp-a.example.com:8443/sse",
      });
      const trigger = mcpEgressTrigger("remote-mcp");
      expect(trigger).toBe("mcp:remote-mcp");
      expect(await egress.allows("mcp-a.example.com:8443", trigger)).toBe(false);
      expect(
        (await egress.listTargets()).some(
          (t) => t.host === "mcp-a.example.com:8443" && t.trigger === trigger && !t.enabled,
        ),
      ).toBe(true);

      // Explicitly allow old host, then update URL to new host -> old host must be revoked
      await egress.setTarget("mcp-a.example.com:8443", trigger, true);
      expect(await egress.allows("mcp-a.example.com:8443", trigger)).toBe(true);

      await registry.update("remote-mcp", { url: "https://mcp-b.example.com/sse" });
      expect(await egress.allows("mcp-a.example.com:8443", trigger)).toBe(false);
      expect(await egress.allows("mcp-b.example.com", trigger)).toBe(false);
      expect(
        (await egress.listTargets()).some(
          (t) => t.host === "mcp-b.example.com" && t.trigger === trigger && !t.enabled,
        ),
      ).toBe(true);

      // Allow new host, then switch transport to stdio -> host revoked
      await egress.setTarget("mcp-b.example.com", trigger, true);
      expect(await egress.allows("mcp-b.example.com", trigger)).toBe(true);

      const switched = await registry.update("remote-mcp", {
        transport: "stdio",
        command: "npx",
        args: ["local-mcp"],
      });
      expect(switched?.transport).toBe("stdio");
      expect(switched?.url).toBeUndefined();
      expect(await egress.allows("mcp-b.example.com", trigger)).toBe(false);

      // Add another http server, allow it, then remove -> revoked
      await registry.add({
        id: "ephemeral-http",
        name: "Ephemeral",
        transport: "http",
        url: "https://ephemeral.example.com/mcp",
      });
      await egress.setTarget("ephemeral.example.com", "mcp:ephemeral-http", true);
      expect(await egress.allows("ephemeral.example.com", "mcp:ephemeral-http")).toBe(true);
      await registry.remove("ephemeral-http");
      expect(await egress.allows("ephemeral.example.com", "mcp:ephemeral-http")).toBe(false);
    });
  });
});
