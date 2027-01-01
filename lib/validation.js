import { createHmac } from "node:crypto";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function normalizeMatric(value) {
  if (typeof value !== "string") throw new HttpError(400, "Enter a valid matriculation number.");
  const normalized = value.trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9][A-Z0-9/-]{3,39}$/.test(normalized)) {
    throw new HttpError(400, "Enter a valid matriculation number.");
  }
  return normalized;
}

export function hashMatric(value, secret) {
  if (!secret) throw new Error("A matriculation lookup secret is required.");
  return createHmac("sha256", secret).update(normalizeMatric(value)).digest("hex");
}

export function validateNewPassword(value) {
  if (typeof value !== "string" || value.length < 14 || value.length > 200) {
    throw new HttpError(400, "New administrator passwords must be between 14 and 200 characters.");
  }
  return value;
}

export function validateSupportMessage(value) {
  if (typeof value !== "string") throw new HttpError(400, "Enter a message.");
  const message = value.trim();
  if (!message || message.length > 2000) throw new HttpError(400, "Messages must be between 1 and 2,000 characters.");
  return message;
}

export function validateBallot(positions, choices) {
  if (!Array.isArray(choices) || choices.length !== positions.length) {
    throw new HttpError(400, "Select exactly one candidate for every position.");
  }
  const byPosition = new Map(choices.map(choice => [choice?.positionId, choice?.candidateId]));
  if (byPosition.size !== positions.length || positions.some(position => !byPosition.get(position.id))) {
    throw new HttpError(400, "Select exactly one candidate for every position.");
  }
  return byPosition;
}
