import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentCli } from "../../../cli-models/agent-clis.js";
import { devinAgent } from "./devin-agent.js";
import { DEVIN_CLI_PROVIDER_ID } from "./provider-id.js";

let files: string | undefined;

afterEach(() => {
  if (files) rmSync(files, { recursive: true, force: true });
  files = undefined;
});

const entry = {
  type: "http" as const,
  name: "rakazo",
  url: "http://127.0.0.1:4321/mcp",
  headers: [{ name: "Authorization", value: "Bearer turn-token" }],
};

describe("devinAgent", () => {
  it("is one of the agent CLIs a deployment can run on", () => {
    expect(agentCli(DEVIN_CLI_PROVIDER_ID)).toBe(devinAgent);
  });

  it("starts Devin with a config folder of its own: tools off, the tool server in, Rakazo's rules", async () => {
    files = mkdtempSync(join(tmpdir(), "rakazo-devin-test-"));

    const launch = await devinAgent.launch({
      files,
      instructions: "You are Pip.",
      toolServer: "rakazo",
      toolServerEntry: entry,
      env: { PATH: "/usr/bin", HOME: "/home/operator" },
    });

    expect(launch.args).toEqual(["acp", "--process-model", "in-process"]);
    expect(launch.env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/operator" });
    // The operator's config folder is replaced; their sign-in, kept in the data folder, is not.
    expect(launch.env.XDG_DATA_HOME).toBeUndefined();
    const folder = join(launch.env.XDG_CONFIG_HOME!, "devin");
    expect(readdirSync(folder).sort()).toEqual(["AGENTS.md", "config.json", "mcp_config.json"]);

    const config = JSON.parse(readFileSync(join(folder, "config.json"), "utf8"));
    expect(config.permissions.allow).toEqual(["mcp__rakazo__*"]);
    for (const tool of ["exec", "Exec", "read", "Read", "edit", "Edit", "grep", "glob"]) {
      expect(config.permissions.deny).toContain(tool);
    }

    const mcp = JSON.parse(readFileSync(join(folder, "mcp_config.json"), "utf8"));
    expect(mcp).toEqual({
      mcpServers: {
        rakazo: {
          url: "http://127.0.0.1:4321/mcp",
          transport: "http",
          headers: { Authorization: "Bearer turn-token" },
        },
      },
    });
    // It holds the turn's bearer token.
    expect(statSync(join(folder, "mcp_config.json")).mode & 0o077).toBe(0);
    expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toBe("You are Pip.");
  });

  it("lists no MCP servers for a turn without tools", async () => {
    files = mkdtempSync(join(tmpdir(), "rakazo-devin-test-"));
    const launch = await devinAgent.launch({
      files,
      instructions: "Summarize.",
      toolServer: "rakazo",
      env: {},
    });
    const mcp = JSON.parse(
      readFileSync(join(launch.env.XDG_CONFIG_HOME!, "devin", "mcp_config.json"), "utf8"),
    );
    expect(mcp).toEqual({ mcpServers: {} });
  });

  it("names Rakazo's tools the way Devin reports them", () => {
    expect(devinAgent.toolCallName("rakazo", "web_search")).toBe("mcp__rakazo__web_search");
    // As Devin reports a call to an MCP tool.
    expect(
      devinAgent.reportedToolName?.({
        sessionUpdate: "tool_call",
        title: "Calling web_search from rakazo",
        _meta: {
          "cognition.ai/toolName": "mcp__rakazo__web_search",
          "cognition.ai/inferenceToolName": "mcp__rakazo__web_search",
        },
      }),
    ).toBe("mcp__rakazo__web_search");
    // One of its own tools is reported under its own name, which is not Rakazo's.
    expect(
      devinAgent.reportedToolName?.({
        sessionUpdate: "tool_call",
        title: "Ran echo",
        _meta: { "cognition.ai/inferenceToolName": "exec" },
      }),
    ).toBe("exec");
    expect(
      devinAgent.reportedToolName?.({ sessionUpdate: "tool_call_update", status: "completed" }),
    ).toBeUndefined();
  });

  it("lets Devin list the tool server's tools, and nothing else of its own", () => {
    const listing = (server: string) => ({
      sessionUpdate: "tool_call",
      title: `Listed MCP tools for ${server}`,
      rawInput: { server_name: server },
      _meta: { "cognition.ai/inferenceToolName": "mcp_list_tools" },
    });
    expect(devinAgent.ignoresToolCall?.(listing("rakazo"), "rakazo")).toBe(true);
    expect(devinAgent.ignoresToolCall?.(listing("github"), "rakazo")).toBe(false);
    expect(
      devinAgent.ignoresToolCall?.(
        { sessionUpdate: "tool_call", _meta: { "cognition.ai/inferenceToolName": "exec" } },
        "rakazo",
      ),
    ).toBe(false);
  });
});
