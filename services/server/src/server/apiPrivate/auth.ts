import type { RequestHandler } from "express";
import { StatusCodes } from "http-status-codes";

// Returns false when no private token is configured.
export function isValidPrivateToken(
  authHeader: string | undefined,
  privateToken: string | undefined,
): boolean {
  const token = authHeader && authHeader.split(" ")[1];
  if (!privateToken) {
    return false;
  }
  return token === privateToken;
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

// The OpenAPI file has no HEAD operations, so the validator does not check a HEAD request.
// The Express router answers it with the GET handler. This makes the validator check it as GET.
// Node sends no body for a HEAD request.
export const validateHeadAsGet: RequestHandler = (req, _res, next) => {
  if (req.method === "HEAD") {
    req.method = "GET";
  }
  next();
};
