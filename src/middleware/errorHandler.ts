import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../utils/AppError.js";

export function notFound(_req: Request, _res: Response) {
  throw new AppError(404, "This API route does not exist");
}

// Every error in the app ends here, so all error replies look the same.
// Express knows this is an error handler because it has four parameters.
export function errorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (error instanceof ZodError) {
    res.status(400).json({ message: error.issues[0]?.message ?? "Invalid input" });
    return;
  }

  if (error instanceof AppError) {
    res.status(error.statusCode).json({ message: error.message });
    return;
  }

  // A photo over the size limit
  if (error instanceof Error && "type" in error && error.type === "entity.too.large") {
    res.status(413).json({ message: "That file is too large" });
    return;
  }

  // Broken JSON in the request body
  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ message: "The request body is not valid JSON" });
    return;
  }

  // Something we did not expect: log it, but do not show details to the user.
  console.error(error);
  res.status(500).json({ message: "Something went wrong on the server" });
}
