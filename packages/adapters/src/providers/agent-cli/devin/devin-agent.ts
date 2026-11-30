import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AcpAgentDescriptor, AcpToolServerEntry } from "../../../runtime/acp/acp-agent.js";
import { DEVIN_CLI_PROVIDER_ID } from "./provider-id.js";

/** Devin's built-in tools, by the names its permission rules take. */
const OWN_TOOLS = ["read", "edit", "grep", "glob", "exec"];

/** Where Devin reports the tool a call is for, beside the protocol's own fields. */
const TOOL_NAME_META = "cognition.ai/toolName";
const INFERENCE_TOOL_NAME_META = "cognition.ai/inferenceToolName";

/**
 * Devin's own config for a turn: every built-in tool denied (both spellings its rules have taken
 * across releases) and only the tool server's tools allowed, so none of them prompts. A call to
 * anything else either is denied or asks for permission, and the runtime stops the turn on that.
 */
export function devinConfig(toolServer: string) {
  return {
    version: 1,
    permission_mode: "auto",
    permissions: {
      deny: [...OWN_TOOLS, ...OWN_TOOLS.map((tool) => tool[0]!.toUpperCase() + tool.slice(1))],
      allow: [`mcp__${toolServer}__*`],
    },
  };
}

/** Devin's MCP config for a turn: Rakazo's tool server and nothing else. */
export function devinMcpConfig(entry: AcpToolServerEntry | undefined) {
  if (!entry) return { mcpServers: {} };
  return {
    mcpServers: {
      [entry.name]: {
        url: entry.url,
        transport: "http",
        headers: Object.fromEntries(entry.headers.map(({ name, value }) => [name, value])),
      },
    },
  };
}

/**
 * Devin runs `devin acp`, as installed. Rakazo never signs it in or reads its sign-in: the operator
 * signs in once with `devin auth login`, and Devin keeps that in its data folder, which stays where
 * it is. Its config folder is swapped for one of Rakazo's for the turn, so the operator's own
 * settings, MCP servers, rules and plugins stay out of the bot's turn. Devin ignores MCP servers a
 * client sends with the session, so the tool server is written into that config folder instead.
 * Devin keeps its own system prompt; Rakazo's instructions are added as its global rules file.
 */
export const devinAgent: AcpAgentDescriptor = {
  id: DEVIN_CLI_PROVIDER_ID,
  label: "Devin",
  command: "devin",
  acceptsImages: true,
  notInstalled:
    "The Devin CLI is not installed on this server. Install it for the user that runs the Rakazo worker.",
  signIn: "Run `devin auth login` in a terminal as the user that runs the Rakazo worker.",
  async launch({ files, instructions, toolServer, toolServerEntry, env }) {
    const configHome = join(files, "config-home");
    const config = join(configHome, "devin");
    await mkdir(config, { recursive: true, mode: 0o700 });
    await writeFile(join(config, "config.json"), JSON.stringify(devinConfig(toolServer)), {
      mode: 0o600,
    });
    // Holds the tool server's bearer token, so private like the rest of the turn's folder.
    await writeFile(
      join(config, "mcp_config.json"),
      JSON.stringify(devinMcpConfig(toolServerEntry)),
      {
        mode: 0o600,
      },
    );
    await writeFile(join(config, "AGENTS.md"), instructions, { mode: 0o600 });
    return {
      // In this process, so the turn's config is the one read and no daemon outlives it.
      args: ["acp", "--process-model", "in-process"],
      env: { ...env, XDG_CONFIG_HOME: configHome },
    };
  },
  toolCallName: (toolServer, tool) => `mcp__${toolServer}__${tool}`,
  reportedToolName: (update) => {
    if (typeof update.name === "string") return update.name;
    const meta = update._meta;
    if (meta && typeof meta === "object") {
      const name = (meta as Record<string, unknown>)[TOOL_NAME_META];
      if (typeof name === "string") return name;
      const inference = (meta as Record<string, unknown>)[INFERENCE_TOOL_NAME_META];
      if (update.sessionUpdate === "tool_call" && typeof inference === "string") return inference;
    }
    return undefined;
  },
  // Before calling an MCP tool, Devin may list the server's tools; listing Rakazo's own is harmless.
  ignoresToolCall: (update, toolServer) => {
    const meta = update._meta as Record<string, unknown> | undefined;
    const input = update.rawInput as Record<string, unknown> | undefined;
    return (
      meta?.[INFERENCE_TOOL_NAME_META] === "mcp_list_tools" && input?.server_name === toolServer
    );
  },
};
