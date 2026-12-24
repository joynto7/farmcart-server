// The same request and answer as Claude's, sent to Google's Gemini instead,
// so the chats do not care which AI is on.
import type Anthropic from "@anthropic-ai/sdk";
import { AppError } from "../utils/AppError.js";

type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** Gemini's own parts for a reply. They carry a signature it wants back unchanged. */
const originals = new WeakMap<object, unknown[]>();

/** Gemini refuses "" in a list of choices, so such a list is told in words. */
function plain(schema: any): any {
  if (Array.isArray(schema)) return schema.map(plain);
  if (!schema || typeof schema !== "object") return schema;
  const copy = Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, plain(value)]));
  if (Array.isArray(schema.enum) && schema.enum.includes("")) {
    delete copy.enum;
    copy.description = `One of: ${schema.enum.filter(Boolean).join(", ")}. Use "" for any.`;
  }
  return copy;
}

function toContents(messages: Params["messages"]) {
  // A result only names the call's id; Gemini also wants the function's name.
  const names = new Map<string, string>();
  return messages.map((message) => {
    const role = message.role === "assistant" ? "model" : "user";
    if (typeof message.content === "string") return { role, parts: [{ text: message.content }] };
    const blocks = message.content as Anthropic.Beta.Messages.BetaContentBlockParam[];
    for (const block of blocks) if (block.type === "tool_use") names.set(block.id, block.name);
    const parts = originals.get(blocks) ??
      blocks.map((block) => {
        if (block.type === "text") return { text: block.text };
        if (block.type === "image" && block.source.type === "base64")
          return { inlineData: { mimeType: block.source.media_type, data: block.source.data } };
        if (block.type === "tool_result")
          return {
            functionResponse: {
              id: block.tool_use_id,
              name: names.get(block.tool_use_id),
              response: { result: JSON.parse(String(block.content)) },
            },
          };
        throw new Error(`Gemini cannot take a ${block.type} block`);
      });
    return { role, parts };
  });
}

export async function askGemini(
  params: Pick<Params, "system" | "messages" | "tools">,
  schema: Record<string, unknown>,
  signal: AbortSignal,
) {
  const base = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com";
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  let data: any;
  try {
    const send = () => fetch(`${base}/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY! },
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      body: JSON.stringify({
        ...(params.system && { systemInstruction: { parts: [{ text: params.system }] } }),
        contents: toContents(params.messages),
        ...(params.tools && {
          tools: [{
            functionDeclarations: (params.tools as Anthropic.Beta.Messages.BetaTool[]).map((tool) => ({
              name: tool.name,
              description: tool.description,
              parametersJsonSchema: plain(tool.input_schema),
            })),
          }],
        }),
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, maxOutputTokens: 16000 },
      }),
    });
    let response = await send();
    // "High demand" often clears at once, mostly on the free plan.
    if (response.status === 503) {
      await new Promise((done) => setTimeout(done, 1500));
      response = await send();
    }
    data = await response.json();
    if (!response.ok) throw new Error(`${response.status} ${data?.error?.message ?? ""}`);
  } catch (error) {
    console.error("AI request failed:", (error as Error).message);
    throw new AppError(503, "The AI is busy. Please try again in a minute");
  }

  const candidate = data.candidates?.[0];
  const parts: any[] = candidate?.content?.parts ?? [];
  const content = parts.flatMap((part, index): object[] => {
    if (part.functionCall) {
      const { id, name, args } = part.functionCall;
      return [{ type: "tool_use", id: id ?? `call_${index}_${name}`, name, input: args ?? {} }];
    }
    return part.text && !part.thought ? [{ type: "text", text: part.text }] : [];
  });
  originals.set(content, parts);
  const stopped = candidate?.finishReason;
  return {
    content,
    stop_reason: stopped !== "STOP" ? stopped : parts.some((part) => part.functionCall) ? "tool_use" : "end_turn",
  } as unknown as Anthropic.Beta.Messages.BetaMessage;
}
