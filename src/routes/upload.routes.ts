import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import express, { Router } from "express";
import { requireRole, verifyToken } from "../middleware/auth.js";
import { useQuota } from "../services/aiUsage.js";
import { AppError } from "../utils/AppError.js";

export const uploadDir = resolve(process.env.UPLOAD_DIR || "uploads");

export const uploadRouter = Router();

/** How much room the saved photos take, in MB. */
async function folderSize() {
  const names = await readdir(uploadDir);
  const sizes = await Promise.all(names.map(async (name) => (await stat(join(uploadDir, name))).size));
  return sizes.reduce((sum, size) => sum + size, 0) / (1024 * 1024);
}

// The browser makes the photo small and JPEG before it sends it.
uploadRouter.post(
  "/",
  verifyToken,
  requireRole("FARMER"),
  express.raw({ type: "image/jpeg", limit: "2mb" }),
  async (req, res) => {
    const photo: unknown = req.body;
    // The first bytes of every JPEG file. The header alone can lie.
    if (!Buffer.isBuffer(photo) || !photo.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))
      throw new AppError(400, "Send a JPG photo");

    await mkdir(uploadDir, { recursive: true });
    // Keeps photos from filling the disk the shop runs on.
    const limit = Number(process.env.UPLOAD_MAX_MB || 500);
    if ((await folderSize()) + photo.length / (1024 * 1024) > limit)
      throw new AppError(507, "Photo storage is full. Paste a photo link instead");
    await useQuota(req.user.id, "upload");
    const name = `${randomUUID()}.jpg`;
    await writeFile(join(uploadDir, name), photo);

    res.status(201).json({ imageUrl: `/api/uploads/${name}` });
  },
);

uploadRouter.use(express.static(uploadDir, { index: false, redirect: false }));
