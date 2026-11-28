"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);

class AuthValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthValidationError";
  }
}

function normalizeEmail(value) {
  if (typeof value !== "string") throw new AuthValidationError("Enter a valid email address.");
  const email = value.trim().toLowerCase();
  const [local, domain, ...extra] = email.split("@");
  const validLocal = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
  const validDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  if (
    email.length > 254
    || extra.length
    || !local
    || local.length > 64
    || !validLocal.test(local)
    || !validDomain.test(domain || "")
  ) {
    throw new AuthValidationError("Enter a valid email address.");
  }
  return email;
}

function validatePassword(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 1024) {
    throw new AuthValidationError("Password must contain between 12 and 1024 characters.");
  }
  return value;
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(validatePassword(password), salt, 64);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

async function verifyPassword(password, encoded) {
  if (typeof password !== "string" || password.length > 1024 || typeof encoded !== "string") return false;
  const [algorithm, saltHex, hashHex] = encoded.split("$");
  if (algorithm !== "scrypt" || !/^[0-9a-f]{32}$/.test(saltHex || "")
    || !/^[0-9a-f]{128}$/.test(hashHex || "")) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function createToken() {
  const token = crypto.randomBytes(32).toString("hex");
  return { token, hash: hashToken(token) };
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

module.exports = {
  AuthValidationError,
  createToken,
  hashPassword,
  hashToken,
  normalizeEmail,
  validatePassword,
  verifyPassword,
};
