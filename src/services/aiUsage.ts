import { prisma } from "../config/prisma.js";
import { AppError } from "../utils/AppError.js";

export type UsageKind = "ask" | "listing" | "upload";

const UPLOADS_PER_DAY = 50; // each farmer
// Bangladesh is 6 hours ahead of UTC all year.
const DHAKA = 6 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

const startOfDay = () => new Date(Math.floor((Date.now() + DHAKA) / DAY) * DAY - DHAKA);
const setting = (name: string, normal: number) => {
  const value = Number(process.env[name] || normal);
  return Number.isFinite(value) ? value : normal;
};

/** Counts one use and returns how many this person has left today, or throws 429. */
export async function useQuota(userId: string, kind: UsageKind) {
  // Written first and counted after, so parallel requests cannot slip past the limit.
  const row = await prisma.aiUsage.create({ data: { userId, kind } });
  const today = { createdAt: { gte: startOfDay() } };
  const paid = { ...today, kind: { in: ["ask", "listing"] } };

  // Anyone can register, so accounts made today share only half of the shop's day.
  // Fake accounts then cannot take it all from everyone else.
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { createdAt: true } });
  const newSince = new Date(Date.now() - DAY);
  const isNew = user.createdAt > newSince;
  const byNewAccounts = (where: object) =>
    isNew ? prisma.aiUsage.count({ where: { ...where, user: { createdAt: { gt: newSince } } } }) : 0;

  let over: string | null = null;
  let left = 0;
  if (kind === "upload") {
    const uploads = { ...today, kind };
    const shop = setting("UPLOAD_DAILY_LIMIT", 200);
    const [mine, everyone, newcomers] = await Promise.all([
      prisma.aiUsage.count({ where: { ...uploads, userId } }),
      prisma.aiUsage.count({ where: uploads }),
      byNewAccounts(uploads),
    ]);
    left = UPLOADS_PER_DAY - mine;
    if (mine > UPLOADS_PER_DAY) over = "You have uploaded too many photos today. Try again tomorrow";
    else if (everyone > shop || newcomers > shop / 2) over = "Photo uploads are full for today. Try again tomorrow";
  } else {
    const shop = setting("AI_DAILY_LIMIT", 200);
    const [mine, everyone, newcomers] = await Promise.all([
      prisma.aiUsage.count({ where: { ...paid, userId } }),
      prisma.aiUsage.count({ where: paid }),
      byNewAccounts(paid),
    ]);
    const limit = setting("AI_USER_DAILY_LIMIT", 20);
    left = limit - mine;
    if (mine > limit) over = "You have used your AI requests for today. Try again tomorrow";
    else if (everyone > shop || newcomers > shop / 2) over = "The AI is resting for today. Try again tomorrow";
  }

  if (over) {
    await prisma.aiUsage.delete({ where: { id: row.id } });
    throw new AppError(429, over);
  }
  return Math.max(0, left);
}
