import { chatAnswerSchema, type ChatTurn } from "../validation/ai.js";
import { basketsFormat, object, runShopTool, runTools, shopPrompt, shopTools } from "./ai.js";
import { buildBaskets, myOrders, type Point } from "./shopData.js";

const chatPrompt =
  `${shopPrompt} This is a chat; earlier turns may list the products you showed. When the customer ` +
  "asks for a change, answer with the new basket. Offer up to 3 short next things they might ask, " +
  "in their language. Use get_my_orders for questions about orders or to order something again, and " +
  "put the ids to show in orderIds. To order again, build a basket from that order's productIds. " +
  "You cannot order, pay or cancel: the app shows buttons for that. Set checkout to true only when " +
  "the customer asks to order products you showed, and then answer with only the one basket they " +
  "mean. If you cannot tell which one, ask, and leave checkout false.";

const tools: Parameters<typeof runTools>[0]["tools"] = [
  ...shopTools,
  {
    name: "get_my_orders",
    description: "This customer's 10 newest orders: status, date, farm, items and total.",
    strict: true,
    input_schema: object({}),
  },
];

const chatFormat = object({
  ...basketsFormat.properties,
  orderIds: { type: "array", items: { type: "string" } },
  checkout: { type: "boolean" },
  suggestions: { type: "array", items: { type: "string" } },
});

const toMessage = (turn: ChatTurn) => {
  const shown = (turn.role === "assistant" ? (turn.baskets ?? []) : []).map(
    (items, index) =>
      `\n[basket ${index + 1}: ${items.map((item) => `${item.quantity} x ${item.productId}`).join(", ")}]`,
  );
  return { role: turn.role, content: turn.text + shown.join("") };
};

/** The next things the AI offers to do, short enough for buttons. */
export const shortList = (suggestions: string[]) =>
  suggestions
    .map((text) => text.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 3);

/** One chat turn. The AI only reads; every change is a button in the app. */
export async function chatReply(customerId: string, turns: ChatTurn[], location?: Point) {
  const answer = await runTools(
    { system: chatPrompt, tools, messages: turns.map(toMessage) },
    chatFormat,
    chatAnswerSchema,
    (name, input) =>
      name === "get_my_orders" ? myOrders(customerId) : runShopTool(name, input, location),
  );
  const budget = answer.budgetTaka > 0 ? answer.budgetTaka : null;
  // Looked up again for this customer, so an id from anywhere else finds nothing.
  const mine = answer.orderIds.length > 0 ? await myOrders(customerId) : [];
  const baskets = await buildBaskets(answer.baskets, budget, location);
  return {
    orders: mine.filter((order) => answer.orderIds.includes(order.id)).slice(0, 3),
    // If none of what it chose can be sold, no other basket may be opened in its place.
    checkout: answer.checkout && (answer.baskets.length === 0 || baskets.length > 0),
    message: answer.message,
    budget,
    baskets,
    suggestions: shortList(answer.suggestions),
  };
}
