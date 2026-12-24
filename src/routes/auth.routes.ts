import bcrypt from "bcrypt";
import { Router } from "express";
import { OAuth2Client } from "google-auth-library";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { User } from "../generated/prisma/client.js";
import { verifyToken } from "../middleware/auth.js";
import { AppError } from "../utils/AppError.js";
import { clearAuthCookie, setAuthCookie } from "../utils/token.js";
import { googleSchema, loginSchema, registerSchema } from "../validation/auth.js";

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

  const user = await prisma.user.findUnique({ where: { email: data.email } });
  const passwordIsCorrect =
    user?.passwordHash && (await bcrypt.compare(data.password, user.passwordHash));

  // Same message for both cases, so nobody can find out which emails exist.
  if (!user || !passwordIsCorrect) throw new AppError(401, "Wrong email or password");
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
