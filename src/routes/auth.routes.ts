import bcrypt from "bcrypt";
import { Router } from "express";
import { OAuth2Client } from "google-auth-library";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { User } from "../generated/prisma/client.js";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { clearLoginTries, countLoginTry } from "../services/loginLimit.js";
import { AppError } from "../utils/AppError.js";
import { clearAuthCookie, setAuthCookie } from "../utils/token.js";
import {
  changePasswordSchema,
  googleSchema,
  locationSchema,
  loginSchema,
  registerSchema,
  updateProfileSchema,
} from "../validation/auth.js";

export const authRouter = Router();

const googleClient = new OAuth2Client(env.GOOGLE_CLIENT_ID);

// Never send the password hash to the client.
function publicUser(user: User) {
  return { id: user.id, name: user.name, email: user.email, role: user.role };
}

authRouter.post("/register", async (req, res) => {
  const data = registerSchema.parse(req.body);

  const existingUser = await prisma.user.findUnique({ where: { email: data.email } });
  if (existingUser) throw new AppError(409, "An account with this email already exists");

  const passwordHash = await bcrypt.hash(data.password, 10);
  const user = await prisma.user.create({
    data: { name: data.name, email: data.email, role: data.role, passwordHash },
  });

  setAuthCookie(res, user.id);
  res.status(201).json({ user: publicUser(user) });
});

authRouter.post("/login", async (req, res) => {
  const data = loginSchema.parse(req.body);
  // Counted before the check, so many tries at the same moment cannot slip through.
  countLoginTry(data.email);

  const user = await prisma.user.findUnique({ where: { email: data.email } });
  const passwordIsCorrect =
    user?.passwordHash && (await bcrypt.compare(data.password, user.passwordHash));

  // Same message for both cases, so nobody can find out which emails exist.
  if (!user || !passwordIsCorrect) throw new AppError(401, "Wrong email or password");
  clearLoginTries(data.email);
  if (user.isBlocked) throw new AppError(403, "Your account is blocked");

  setAuthCookie(res, user.id);
  res.json({ user: publicUser(user) });
});

authRouter.post("/google", async (req, res) => {
  const { credential } = googleSchema.parse(req.body);
  if (!env.GOOGLE_CLIENT_ID) throw new AppError(503, "Google login is not set up");

  // Google signs the credential. verifyIdToken checks that signature
  // and that the token was made for our app.
  const ticket = await googleClient
    .verifyIdToken({ idToken: credential, audience: env.GOOGLE_CLIENT_ID })
    .catch(() => null);
  const profile = ticket?.getPayload();
  if (!profile?.email || !profile.email_verified) throw new AppError(401, "Google login failed");

  const email = profile.email.toLowerCase();
  let user = await prisma.user.findUnique({ where: { googleId: profile.sub } });

  if (!user) {
    // We do not verify emails at registration, so a password account may
    // belong to someone else. We do not join the two accounts automatically.
    const emailIsUsed = await prisma.user.findUnique({ where: { email } });
    if (emailIsUsed) throw new AppError(409, "This email has a password. Log in with it instead");

    user = await prisma.user.create({
      data: { name: profile.name ?? email, email, googleId: profile.sub },
    });
  }

  if (user.isBlocked) throw new AppError(403, "Your account is blocked");

  setAuthCookie(res, user.id);
  res.json({ user: publicUser(user) });
});

authRouter.post("/logout", (_req, res) => {
  clearAuthCookie(res);
  res.json({ message: "Logged out" });
});

// The client calls this after a page reload to find out who is logged in.
authRouter.get("/me", verifyToken, (req, res) => {
  res.json({ user: req.user });
});

// ---------- Your own account ----------
// The id always comes from the login cookie, so nobody can edit someone else.

function profile(user: User) {
  const { phone, address, photoUrl, coverUrl, about, area, latitude, longitude, showExactLocation } = user;
  return {
    ...publicUser(user),
    createdAt: user.createdAt,
    hasPassword: Boolean(user.passwordHash),
    ...{ phone, address, photoUrl, coverUrl, about, area, latitude, longitude, showExactLocation },
  };
}

async function passwordMatches(user: User, password: string | undefined) {
  return Boolean(password && user.passwordHash && (await bcrypt.compare(password, user.passwordHash)));
}

authRouter.get("/profile", verifyToken, async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user.id } });
  res.json({ profile: profile(user) });
});

authRouter.patch("/profile", verifyToken, async (req, res) => {
  const data = updateProfileSchema.parse(req.body);
  const current = await prisma.user.findUniqueOrThrow({ where: { id: req.user.id } });

  if (data.email !== current.email) {
    // A stolen session must not be enough to take over the account.
    if (!current.passwordHash) throw new AppError(400, "A Google account keeps its Google email");
    if (!(await passwordMatches(current, data.currentPassword))) {
      throw new AppError(400, "Your current password is wrong");
    }
    const emailIsUsed = await prisma.user.findUnique({ where: { email: data.email } });
    if (emailIsUsed) throw new AppError(409, "An account with this email already exists");
  }

  const user = await prisma.user.update({
    where: { id: current.id },
    // Fields that were not sent are undefined, and Prisma leaves those as they are.
    data: {
      name: data.name,
      email: data.email,
      phone: data.phone,
      address: data.address,
      photoUrl: data.photoUrl,
      coverUrl: data.coverUrl,
      about: data.about,
    },
  });
  res.json({ profile: profile(user) });
});

authRouter.patch("/password", verifyToken, async (req, res) => {
  const data = changePasswordSchema.parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user.id } });

  if (!user.passwordHash) throw new AppError(400, "You log in with Google, so there is no password to change");
  if (!(await passwordMatches(user, data.currentPassword))) {
    throw new AppError(400, "Your current password is wrong");
  }

  const passwordHash = await bcrypt.hash(data.newPassword, 10);
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
  res.json({ message: "Password changed" });
});

authRouter.put("/location", verifyToken, requireRole("FARMER"), async (req, res) => {
  const data = locationSchema.parse(req.body);
  const user = await prisma.user.update({ where: { id: req.user.id }, data });
  res.json({ profile: profile(user) });
});

authRouter.delete("/location", verifyToken, requireRole("FARMER"), async (req, res) => {
  const user = await prisma.user.update({
    where: { id: req.user.id },
    data: { latitude: null, longitude: null, area: null, showExactLocation: false },
  });
  res.json({ profile: profile(user) });
});
