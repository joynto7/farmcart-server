// The Gemini side of the AI, against a pretend Google API. No database is used.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { z } from "zod";

const requests: { url: string; key: unknown; body: any }[] = [];
let queue: { status?: number; body: unknown }[] = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push({ url: req.url!, key: req.headers["x-goog-api-key"], body: JSON.parse(body) });
  const next = queue.shift() ?? { status: 500, body: {} };
  res.writeHead(next.status ?? 200, { "content-type": "application/json" });
  res.end(JSON.stringify(next.body));
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
after(() => server.close());

Object.assign(process.env, {
  DATABASE_URL: "postgresql://unused@127.0.0.1:1/unused_test",
  NODE_ENV: "test",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  CLIENT_URL: "http://client.test",
  SERVER_URL: "http://server.test",
  SSLCOMMERZ_STORE_ID: "store",
  SSLCOMMERZ_STORE_PASSWORD: "secret",
  ANTHROPIC_API_KEY: "",
  GEMINI_API_KEY: "gemini-test-key",
  GEMINI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
});
const { aiCompany, aiEnabled, object, runTools } = await import("../src/services/ai.js");

const reply = (parts: object[], finishReason = "STOP") => ({ body: { candidates: [{ content: { role: "model", parts }, finishReason }] } });
const format = object({ message: { type: "string" } });
const schema = z.object({ message: z.string() });
const tools = [
  { name: "find", description: "Find things", strict: true, input_schema: object({ kind: { type: "string", enum: ["", "A"] } }) },
];
const ask = (run: (name: string, input: unknown) => Promise<unknown> = async () => []) =>
  runTools({ system: "Be useful", tools, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "user", content: "find" }] }, format, schema, run);

test("a Gemini key switches the AI on, as Google", () => {
  assert.equal(aiEnabled(), true);
  assert.equal(aiCompany(), "Google");
});

test("Gemini runs a tool and gives the JSON answer", async () => {
  const call = { functionCall: { id: "c1", name: "find", args: { kind: "A" } }, thoughtSignature: "sig-1" };
  queue = [reply([call]), reply([{ text: "thinking", thought: true }, { text: '{"message":"Found"}' }])];
  const seen: unknown[] = [];
  const answer = await ask(async (name, input) => {
    seen.push([name, input]);
    return [{ id: "p1" }];
  });
  assert.deepEqual(answer, { message: "Found" });
  assert.deepEqual(seen, [["find", { kind: "A" }]]);

  const [first, second] = requests;
  assert.match(first!.url, /\/v1beta\/models\/.+:generateContent$/);
  assert.equal(first!.key, "gemini-test-key");
  assert.equal(first!.body.systemInstruction.parts[0].text, "Be useful");
  assert.deepEqual(first!.body.contents.map((c: any) => c.role), ["user", "model", "user"]);
  assert.equal(first!.body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(first!.body.generationConfig.responseJsonSchema, format);
  // Gemini refuses an empty word in a list of choices.
  assert.equal(JSON.stringify(first!.body.tools).includes('""'), false);
  // The model's own parts go back unchanged, then the result.
  assert.deepEqual(second!.body.contents.at(-2), { role: "model", parts: [call] });
  assert.deepEqual(second!.body.contents.at(-1), {
    role: "user",
    parts: [{ functionResponse: { id: "c1", name: "find", response: { result: [{ id: "p1" }] } } }],
  });
});

test("a Gemini error or cut answer is a clear message", async () => {
  queue = [{ status: 429, body: { error: { message: "quota" } } }];
  await assert.rejects(ask(), { statusCode: 503 });
  queue = [reply([{ text: '{"message":"half' }], "MAX_TOKENS")];
  await assert.rejects(ask(), { statusCode: 502 });
});

test("a busy Gemini is tried once more", async () => {
  const busy = { status: 503, body: { error: { message: "high demand" } } };
  queue = [busy, reply([{ text: '{"message":"Found"}' }])];
  assert.deepEqual(await ask(), { message: "Found" });
  requests.length = 0;
  queue = [busy, busy, reply([{ text: '{"message":"Found"}' }])];
  await assert.rejects(ask(), { statusCode: 503 });
  assert.equal(requests.length, 2);
});
