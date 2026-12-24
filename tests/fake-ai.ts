// A pretend Anthropic API, so tests and screen checks cost nothing.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeReply = { content: unknown[]; stop_reason: string };

/** A reply with the JSON answer our code asks for. */
export const answer = (value: unknown, stop_reason = "end_turn"): FakeReply => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  stop_reason,
});
/** A reply where the AI asks to run one of our functions. */
export const toolCall = (name: string, input: unknown, id = `toolu_${name}`): FakeReply => ({
  content: [{ type: "tool_use", id, name, input }],
  stop_reason: "tool_use",
});

export async function startFakeAi(port = 0) {
  const requests: any[] = [];
  let queue: FakeReply[] = [];
  let failure = 0;

  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.setHeader("content-type", "application/json");
    const next = queue.shift();
    if (failure || !next) {
      res.statusCode = failure || 500;
      // Tells the SDK not to retry, so tests stay quick.
      res.setHeader("x-should-retry", "false");
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "fake failure" } }));
      return;
    }
    res.end(JSON.stringify({
      id: "msg_fake", type: "message", role: "assistant", model: "claude-opus-5-6",
      stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, ...next,
    }));
  });
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    reply(...replies: FakeReply[]) { queue = replies; failure = 0; requests.length = 0; },
    fail(status: number) { failure = status; queue = []; requests.length = 0; },
    close: () => server.close(),
  };
}
