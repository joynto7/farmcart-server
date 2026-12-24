import type { NextFunction, Request, Response } from "express";

// Tells browsers how to treat our replies. This API only sends data and photos,
// so nothing in a reply may load or run anything.
export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.set({
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff", // do not guess another file type
    "X-Frame-Options": "DENY", // no other site may show this in a frame
    "Referrer-Policy": "strict-origin-when-cross-origin", // other sites do not see the full address
  });
  next();
}
