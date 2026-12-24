import { AppError } from "../utils/AppError.js";

// Stops password guessing: 5 tries for one email, then a break.
// It counts per email and not per visitor address, because the Next.js site
// forwards every request, so here all visitors seem to have the same address.
// The counts are kept in memory. That is enough for one server; a restart clears them.
const MAX_TRIES = 5;
const MINUTE = 60 * 1000;
const BREAK = 15 * MINUTE;

const tries = new Map<string, { count: number; until: number }>();

/** Counts one login try, or throws 429 when this email has used all of them. */
export function countLoginTry(email: string) {
  const now = Date.now();
  // Drop the ones that are over. A Map keeps its order, so the oldest come first.
  for (const [key, { until }] of tries) {
    if (until > now) break;
    tries.delete(key);
  }

  const mine = tries.get(email) ?? { count: 0, until: now + BREAK };
  if (mine.count >= MAX_TRIES) {
    const minutes = Math.ceil((mine.until - now) / MINUTE);
    throw new AppError(429, `Too many wrong passwords. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  }
  mine.count += 1;
  tries.set(email, mine);
}

/** The password was right, so the next mistake starts at one again. */
export function clearLoginTries(email: string) {
  tries.delete(email);
}
