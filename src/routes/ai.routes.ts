import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Router } from "express";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { aiCompany, aiEnabled, askForBaskets, draftListing } from "../services/ai.js";
import { useQuota } from "../services/aiUsage.js";
import { chatReply } from "../services/chat.js";
import { farmerReply } from "../services/farmerChat.js";
import { priceHint } from "../services/shopData.js";
import { AppError } from "../utils/AppError.js";
import { askSchema, chatSchema, farmerChatSchema, listingSchema, priceHintSchema } from "../validation/ai.js";
import { uploadDir } from "./upload.routes.js";

export const aiRouter = Router();

// The pages ask this before they show any AI button.
aiRouter.get("/status", (_req, res) => {
  res.json({ enabled: aiEnabled(), company: aiCompany() });
});

function requireAi() {
  if (!aiEnabled()) throw new AppError(503, "AI features are not switched on");
}

aiRouter.post("/listing", verifyToken, requireRole("FARMER"), async (req, res) => {
  requireAi();
  const { imageUrl } = listingSchema.parse(req.body);
  const photo = await readFile(join(uploadDir, basename(imageUrl))).catch(() => {
    throw new AppError(404, "Photo not found. Upload it again");
  });
  await useQuota(req.user.id, "listing");

  const draft = await draftListing(photo);
  res.json(draft ? { draft } : { draft: null, message: "This does not look like farm produce" });
});

aiRouter.post("/ask", verifyToken, requireRole("CUSTOMER"), async (req, res) => {
  requireAi();
  const { text, location } = askSchema.parse(req.body);
  await useQuota(req.user.id, "ask");

  res.json(await askForBaskets(text, location));
});

aiRouter.post("/chat", verifyToken, requireRole("CUSTOMER"), async (req, res) => {
  requireAi();
  const { messages, location } = chatSchema.parse(req.body);
  const left = await useQuota(req.user.id, "ask");

  res.json({ ...(await chatReply(req.user.id, messages, location)), left });
});

aiRouter.post("/farmer-chat", verifyToken, requireRole("FARMER"), async (req, res) => {
  requireAi();
  const { messages } = farmerChatSchema.parse(req.body);
  const left = await useQuota(req.user.id, "ask");

  res.json({ ...(await farmerReply(req.user.id, messages)), left });
});

// Plain arithmetic on our own data, so it needs no AI and uses no quota.
aiRouter.get("/price-hint", verifyToken, requireRole("FARMER"), async (req, res) => {
  const { name, category, packSize } = priceHintSchema.parse(req.query);
  res.json({ hint: await priceHint(req.user.id, name, category, packSize) });
});
