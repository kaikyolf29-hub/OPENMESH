import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ChatMessage, Credential, NormalizedChunk } from "../../src/contracts/index.js";
import { ToolCallAccumulator } from "../../src/providers/index.js";

export function fixture(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${path}`, import.meta.url)), "utf8");
}

export const cred = (provider: string, extra: Partial<Credential> = {}): Credential => ({
  id: `${provider}-main`,
  provider,
  tier: "paid",
  getSecret: async () => "test-key-not-real-0000",
  ...extra,
});

/** A conversation with system prompt, image, tool call and tool result. */
export const conversation: ChatMessage[] = [
  { role: "system", content: "You are a weather bot." },
  {
    role: "user",
    content: [
      { type: "text", text: "Weather where this photo was taken?" },
      { type: "image", url: "data:image/png;base64,iVBORw0KGgo=" },
    ],
  },
  {
    role: "assistant",
    content: "Checking.",
    toolCalls: [{ id: "call_1", name: "get_weather", arguments: '{"city":"Recife"}' }],
  },
  { role: "tool", toolCallId: "call_1", content: '{"temp":31}' },
  { role: "user", content: "Thanks!" },
];

export interface Collected {
  text: string;
  reasoning: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  usage?: Extract<NormalizedChunk, { type: "usage" }>["usage"];
  finish?: string;
}

export async function collectChunks(iter: AsyncIterable<NormalizedChunk>): Promise<Collected> {
  const out: Collected = { text: "", reasoning: "", toolCalls: [] };
  const tools = new ToolCallAccumulator();
  for await (const c of iter) {
    if (c.type === "text") out.text += c.text;
    else if (c.type === "reasoning") out.reasoning += c.text;
    else if (c.type === "tool_call") tools.push(c);
    else if (c.type === "usage") out.usage = c.usage;
    else if (c.type === "done") out.finish = c.finishReason;
  }
  out.toolCalls = tools.list();
  return out;
}
