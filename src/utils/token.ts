import type { CookieOptions, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

const COOKIE_NAME = "token";
const SEVEN_DAYS_IN_SECONDS = 7 * 24 * 60 * 60;

const cookieOptions: CookieOptions = {
  httpOnly: true, // JavaScript in the browser cannot read it
  secure: env.NODE_ENV === "production", // HTTPS only on the live site
  sameSite: "lax", // other websites cannot send it with their POST requests
  path: "/",
};

// The token only says who the user is. Role and blocked status
// are read from the database on every request.
export function setAuthCookie(res: Response, userId: string) {
  const token = jwt.sign({ userId }, env.JWT_SECRET, {
    expiresIn: SEVEN_DAYS_IN_SECONDS,
  });
  res.cookie(COOKIE_NAME, token, {
    ...cookieOptions,
    maxAge: SEVEN_DAYS_IN_SECONDS * 1000,
  });
}

export function clearAuthCookie(res: Response) {
  res.clearCookie(COOKIE_NAME, cookieOptions);
}

// Returns the user id, or null when the token is missing, changed or expired.
export function readUserId(token: string | undefined): string | null {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as { userId: string };
    return payload.userId;
  } catch {
    return null;
  }
}
