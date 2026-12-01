import { timingSafeEqual } from "crypto";
import type { RequestHandler } from "express";
import { StatusCodes } from "http-status-codes";

// Returns false when no private token is configured.
export function isValidPrivateToken(
  authHeader: string | undefined,
  privateToken: string | undefined,
): boolean {
  if (!privateToken || !authHeader) {
    return false;
  }
  const [scheme, token] = authHeader.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) {
    return false;
  }
  const given = Buffer.from(token);
  const expected = Buffer.from(privateToken);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Guards the /private routes. It does not depend on the OpenAPI validator.
export function privateAuth(privateToken: string | undefined): RequestHandler {
  return (req, res, next) => {
    if (isValidPrivateToken(req.headers["authorization"], privateToken)) {
      next();
      return;
    }
    const message = "Unauthorized";
    res.status(StatusCodes.UNAUTHORIZED).json({ error: message, message });
  };
}

// The OpenAPI validator and the Express router parse the request target differently.
// Only the origin form without a fragment gives the same path in both.
export const requireOriginFormTarget: RequestHandler = (req, res, next) => {
  if (req.url.startsWith("/") && !req.url.includes("#")) {
    next();
    return;
  }
  const message = "Invalid request target";
  res.status(StatusCodes.BAD_REQUEST).json({ error: message, message });
};
