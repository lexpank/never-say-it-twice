// A minimal MCP server over stdio: newline-delimited JSON-RPC 2.0. No SDK; four methods are all we need.
import { createInterface } from "node:readline";
import { TOOLS, runTool, text, type Tool } from "./tools.ts";
import { projectRoot } from "../store/paths.ts";
import { audit } from "../util/log.ts";
import { contextFor, scrubClip, scrubDeep } from "../secrets/scrub.ts";

/** Every reply is scrubbed with the project's known values, whatever built it. Claude still gets the message. */
function clean<T>(reply: T, root: string): T {
  try {
    return scrubDeep(reply, contextFor(root), [], true);
  } catch {
    return text("reply withheld: it could not be checked for secrets", true) as T;
  }
}

const PROTOCOL = "2025-06-18";
const KNOWN_PROTOCOLS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const SERVER_INFO = { name: "never-say-it-twice", version: "0.1.0" };

// Claude Code adds this to the system prompt, so a fresh project with no rules still knows what the memory is for.
const INSTRUCTIONS =
  "This server is the project's memory. Call `remember` when the user states a lasting rule, preference, decision or correction: " +
  "include why (if known), the narrowest scope, and put \"until X\" into expires. Do not call it for one-off task instructions. " +
  "Call remember even when you also edit CLAUDE.md: memory keeps who, when and why, and scope/expiry. A rule that matches a CLAUDE.md line is kept as its record and is not shown twice. " +
  "Never store secrets; say where they live instead. `list_rules` shows what is remembered.";

type Req = { jsonrpc: "2.0"; id?: number | string | null; method: string; params?: Record<string, unknown> };
type Res = { jsonrpc: "2.0"; id: number | string | null; result?: unknown; error?: { code: number; message: string } };

export function dispatch(req: Req, root: string, tools: Tool[] = TOOLS): Res | null {
  const id = req.id ?? null;
  const isNotification = req.id === undefined;
  const ok = (result: unknown): Res => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): Res => ({ jsonrpc: "2.0", id, error: { code, message } });

  switch (req.method) {
    case "initialize": {
      const asked = req.params?.protocolVersion;
      const version = typeof asked === "string" && KNOWN_PROTOCOLS.includes(asked) ? asked : PROTOCOL;
      return ok({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return null;
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = req.params?.name;
      const tool = tools.find((t) => t.name === name);
      if (!tool) return fail(-32602, `unknown tool: ${scrubClip(String(name), 100, root)}`);
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        return ok(clean(runTool(tool, args, root), root));
      } catch (e) {
        const msg = scrubClip(String((e as Error)?.message ?? e), 300, root, "");
        audit(root, { event: "tool-error", tool: tool.name, error: msg });
        return ok(clean(text(`${tool.name} failed: ${msg}`, true), root));
      }
    }
    default:
      return isNotification ? null : fail(-32601, `method not found: ${scrubClip(String(req.method), 100, root)}`);
  }
}

export function serve(): void {
  const root = projectRoot();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let res: Res | null;
    try {
      res = dispatch(JSON.parse(line) as Req, root);
    } catch {
      res = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    if (res) process.stdout.write(JSON.stringify(res) + "\n");
  });
  rl.on("close", () => process.exit(0));
}
