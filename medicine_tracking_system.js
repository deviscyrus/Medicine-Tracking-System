"use strict";

/**
 * Medicine Tracking System
 * ------------------------
 * Local Node.js web application for managing medicine catalogue, centres,
 * suppliers, stock, movement history, reports, and MongoDB ACID workflows.
 *
 * Start with `npm install` followed by `npm start`. The interface is served at
 * http://127.0.0.1:3000 by default. Set MONGO_URI and PORT to customize it.
 */

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { MongoClient, ObjectId, ReadConcern, WriteConcern } = require("mongodb");
const auth = require("./auth.js");

/** Load the project's local settings without replacing environment overrides. */
function loadLocalConfig() {
  const file = path.join(__dirname, "med_connect.env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || Object.hasOwn(process.env, match[1])) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

loadLocalConfig();

const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI || "mongodb://127.0.0.1:27017";
const DB_NAME = process.env.MONGO_DATABASE || process.env.MONGO_DB_NAME || "medicine_tracking_system_db";
const PORT = Number.parseInt(process.env.PORT || "3000", 10);
const LEGACY_SYSTEM_ADMIN_EMAIL = "cyruspius256@gmail.com";
const SYSTEM_ADMIN_EMAIL = "deviscyrus@gmail.com";
function getListenHost(env = process.env) {
  if (env.RENDER === "true" || env.RENDER_EXTERNAL_URL) return "0.0.0.0";
  return env.HOST || "127.0.0.1";
}
function getPublicBaseUrl(env = process.env, port = PORT) {
  return env.APP_BASE_URL || env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${port}`;
}
const HOST = getListenHost();
const PUBLIC_BASE_URL = getPublicBaseUrl();
const IMAGE_ASSETS = new Map([
  ["/assets/health-worker.jpg", "health-worker.jpg"],
  ["/assets/medicines.jpg", "medicines.jpg"],
  ["/assets/clinical-care.jpg", "clinical-care.jpg"],
]);
const BODY_LIMIT = 1024 * 1024;
const LEVELS = ["HC II", "HC III", "HC IV", "Hospital"];
const CATEGORIES = ["Antimalarial", "Antibiotic", "Painkiller", "Rehydration"];
const UNITS = ["tablets", "capsules", "sachets"];
const ID_BASE = { healthcentres: 0, medicines: 100, suppliers: 200, patients: 300 };
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;
const COLLECTION_SCHEMAS = {
  healthcentres: {
    bsonType: "object",
    required: ["name", "district", "level", "location"],
    properties: {
      name: { bsonType: "string", minLength: 2 },
      district: { bsonType: "string", minLength: 2 },
      level: { enum: LEVELS },
      location: {
        bsonType: "object",
        required: ["type", "coordinates"],
        properties: {
          type: { enum: ["Point"] },
          coordinates: { bsonType: "array", minItems: 2, maxItems: 2 },
        },
      },
    },
  },
  medicines: {
    bsonType: "object",
    required: ["name", "category", "unit", "minLevel"],
    properties: {
      name: { bsonType: "string", minLength: 2 },
      category: { enum: CATEGORIES },
      unit: { enum: UNITS },
      minLevel: { bsonType: ["int", "long"], minimum: 0 },
    },
  },
  suppliers: {
    bsonType: "object",
    required: ["name", "contact", "supplies"],
    properties: {
      name: { bsonType: "string", minLength: 2 },
      contact: { bsonType: "string" },
      supplies: { bsonType: "array", items: { bsonType: ["int", "long"] } },
    },
  },
  stockrecords: {
    bsonType: "object",
    required: ["centreId", "medicineId", "quantity", "expiry", "recorded"],
    properties: {
      centreId: { bsonType: ["int", "long"] },
      medicineId: { bsonType: ["int", "long"] },
      quantity: { bsonType: ["int", "long"], minimum: 0 },
      expiry: { bsonType: "date" },
      recorded: { bsonType: "date" },
    },
  },
  expired_stock: {
    bsonType: "object",
    required: ["centreId", "medicineId", "quantity", "expiry", "recorded", "quarantinedAt"],
    properties: {
      centreId: { bsonType: ["int", "long"] },
      medicineId: { bsonType: ["int", "long"] },
      quantity: { bsonType: ["int", "long"], minimum: 0 },
      expiry: { bsonType: "date" },
      recorded: { bsonType: "date" },
      quarantinedAt: { bsonType: "date" },
    },
  },
  stock_movements: {
    bsonType: "object",
    required: ["type", "medicineId", "quantity", "at"],
    properties: {
      type: { enum: ["DISPENSE", "RECEIVE", "TRANSFER", "ADJUST", "EXPIRE"] },
      medicineId: { bsonType: ["int", "long"] },
      quantity: { bsonType: ["int", "long"], minimum: 0 },
      at: { bsonType: "date" },
    },
  },
  requests: {
    bsonType: "object",
    required: ["requestType", "medicineId", "quantity", "status", "createdAt", "updatedAt", "history"],
    properties: {
      requestType: { enum: ["supplier", "transfer"] },
      supplierId: { bsonType: ["int", "long"] },
      centreId: { bsonType: ["int", "long"] },
      sourceCentreId: { bsonType: ["int", "long"] },
      destinationCentreId: { bsonType: ["int", "long"] },
      medicineId: { bsonType: ["int", "long"] },
      quantity: { bsonType: ["int", "long"], minimum: 1 },
      status: { enum: ["pending", "approved", "rejected", "in_progress", "completed", "cancelled"] },
      recipientEmail: { bsonType: "string" },
      createdById: { bsonType: "string" },
      createdByName: { bsonType: "string" },
      createdAt: { bsonType: "date" },
      updatedAt: { bsonType: "date" },
      history: { bsonType: "array" },
    },
  },
  patients: {
    bsonType: "object",
    required: ["name", "gender", "dateOfBirth", "healthCentreId", "createdAt"],
    properties: {
      name: { bsonType: "string", minLength: 2 },
      gender: { enum: ["Female", "Male", "Other"] },
      dateOfBirth: { bsonType: "date" },
      phone: { bsonType: "string" },
      address: { bsonType: "string" },
      allergies: { bsonType: "string" },
      healthCentreId: { bsonType: ["int", "long"] },
      createdAt: { bsonType: "date" },
    },
  },
  patient_visits: {
    bsonType: "object",
    required: ["patientId", "healthCentreId", "doctorId", "doctorName", "complaint", "diagnosis", "report", "medication", "at"],
    properties: {
      patientId: { bsonType: ["int", "long"] },
      healthCentreId: { bsonType: ["int", "long"] },
      doctorId: { bsonType: "string" },
      doctorName: { bsonType: "string" },
      complaint: { bsonType: "string" },
      diagnosis: { bsonType: "string" },
      report: { bsonType: "string" },
      medication: { bsonType: "object" },
      at: { bsonType: "date" },
    },
  },
  users: {
    bsonType: "object",
    required: ["name", "email", "passwordHash", "role", "active", "createdAt"],
    properties: {
      name: { bsonType: "string" },
      email: { bsonType: "string" },
      passwordHash: { bsonType: "string" },
      role: { enum: ["system_admin", "manager", "receptionist", "doctor"] },
      healthCentreId: { bsonType: ["int", "long"] },
      active: { bsonType: "bool" },
      createdAt: { bsonType: "date" },
    },
  },
  record_archive: {
    bsonType: "object",
    required: ["resource", "recordId", "record", "deletedAt", "deletedById", "deletedByName"],
    properties: {
      resource: { bsonType: "string" },
      recordId: { bsonType: ["string", "int", "long", "objectId"] },
      record: { bsonType: "object" },
      deletedAt: { bsonType: "date" },
      deletedById: { bsonType: "string" },
      deletedByName: { bsonType: "string" },
      healthCentreId: { bsonType: ["int", "long"] },
      restoredAt: { bsonType: "date" },
      restoredById: { bsonType: "string" },
      restoredByName: { bsonType: "string" },
    },
  },
  audit_logs: {
    bsonType: "object",
    required: ["actorId", "actorName", "action", "resource", "at"],
    properties: {
      actorId: { bsonType: "string" },
      actorName: { bsonType: "string" },
      action: { bsonType: "string" },
      resource: { bsonType: "string" },
      recordId: { bsonType: ["string", "int", "long", "objectId"] },
      healthCentreId: { bsonType: ["int", "long"] },
      at: { bsonType: "date" },
      details: { bsonType: "object" },
    },
  },
};

class BusinessError extends Error {
  /** Create an error for an invalid business operation or missing record. */
  constructor(message, statusCode = 400) {
    super(message);
    this.name = "BusinessError";
    this.statusCode = statusCode;
  }
}

let client;
let db;
let transactionsSupported = false;

/** Return the current time as a JavaScript Date for MongoDB UTC timestamps. */
function now() {
  return new Date();
}

/** Return a valid integer or raise a clear validation error. */
function integer(value, label, { minimum = Number.MIN_SAFE_INTEGER } = {}) {
  if (typeof value === "string" && value.trim() === "") {
    throw new BusinessError(`${label} is required.`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new BusinessError(`${label} must be an integer greater than or equal to ${minimum}.`);
  }
  return parsed;
}

/** Validate required text values and trim surrounding whitespace. */
function text(value, label, minimumLength = 1) {
  if (typeof value !== "string" || value.trim().length < minimumLength) {
    throw new BusinessError(`${label} must contain at least ${minimumLength} character(s).`);
  }
  return value.trim();
}

/** Validate and normalize a submitted date, interpreting date-only values as UTC. */
function dateValue(value, label = "Date") {
  const dateOnly = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const candidate = dateOnly ? new Date(`${value}T00:00:00.000Z`) : new Date(value);
  if (Number.isNaN(candidate.getTime())) {
    throw new BusinessError(`${label} must be a valid date.`);
  }
  if (dateOnly && candidate.toISOString().slice(0, 10) !== value) {
    throw new BusinessError(`${label} must be a valid calendar date.`);
  }
  return candidate;
}

/** Return a valid finite floating-point number for geographic coordinates. */
function coordinate(value, label, minimum, maximum) {
  if (typeof value === "string" && value.trim() === "") {
    throw new BusinessError(`${label} is required.`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < minimum || parsed > maximum) {
    throw new BusinessError(`${label} must be between ${minimum} and ${maximum}.`);
  }
  return parsed;
}

function utcDayStart(value) {
  const date = new Date(value);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Ensure a choice value is included in its supported option list. */
function choice(value, options, label) {
  if (!options.includes(value)) {
    throw new BusinessError(`${label} must be one of: ${options.join(", ")}.`);
  }
  return value;
}

/** Add session options only when a transaction session is active. */
function sessionOptions(session) {
  return session ? { session } : {};
}

/** Connect to MongoDB, prepare validated collections, and detect transaction support. */
async function connectDatabase() {
  client = new MongoClient(MONGO_URI, {
    serverSelectionTimeoutMS: 5000,
    writeConcern: { w: "majority", j: true },
  });
  await client.connect();
  const hello = await client.db("admin").command({ hello: 1 });
  transactionsSupported = Boolean(hello.setName) || hello.msg === "isdbgrid";
  db = client.db(DB_NAME);

  await setupDatabase();
}

/** Create collection validators and indexes while retaining existing documents. */
async function setupDatabase() {
  const existing = new Set(await db.listCollections({}, { nameOnly: true }).toArray().then(
    (collections) => collections.map((collection) => collection.name),
  ));
  for (const [name, schema] of Object.entries(COLLECTION_SCHEMAS)) {
    if (!existing.has(name)) {
      await db.createCollection(name, { validator: { $jsonSchema: schema } });
    }
  }
  await db.command({
    collMod: "users",
    validator: { $jsonSchema: COLLECTION_SCHEMAS.users },
    validationLevel: "moderate",
    validationAction: "error",
  });
  await Promise.all([
    db.collection("healthcentres").createIndex({ name: 1 }, { unique: true }),
    db.collection("healthcentres").createIndex({ location: "2dsphere" }),
    db.collection("medicines").createIndex({ name: 1 }, { unique: true }),
    db.collection("suppliers").createIndex({ name: 1 }, { unique: true }),
    db.collection("stockrecords").createIndex(
      { centreId: 1, medicineId: 1 },
      { unique: true },
    ),
    db.collection("stockrecords").createIndex({ expiry: 1 }),
    db.collection("expired_stock").createIndex({ centreId: 1, medicineId: 1 }),
    db.collection("stock_movements").createIndex({ at: -1 }),
    db.collection("requests").createIndex({ updatedAt: -1 }),
    db.collection("requests").createIndex({ status: 1, updatedAt: -1 }),
    db.collection("requests").createIndex({ createdById: 1, updatedAt: -1 }),
    db.collection("requests").createIndex({ sourceCentreId: 1, updatedAt: -1 }),
    db.collection("requests").createIndex({ destinationCentreId: 1, updatedAt: -1 }),
    db.collection("requests").createIndex({ centreId: 1, updatedAt: -1 }),
    db.collection("patients").createIndex({ healthCentreId: 1, name: 1 }),
    db.collection("patient_visits").createIndex({ patientId: 1, at: -1 }),
    db.collection("users").createIndex({ email: 1 }, { unique: true }),
    db.collection("users").createIndex({ role: 1, healthCentreId: 1, active: 1 }),
    db.collection("record_archive").createIndex({ deletedAt: -1 }),
    db.collection("record_archive").createIndex({ resource: 1, deletedAt: -1 }),
    db.collection("audit_logs").createIndex({ at: -1 }),
    db.collection("audit_logs").createIndex({ actorId: 1, at: -1 }),
    db.collection("sessions").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("auth_tokens").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    db.collection("auth_setup").updateOne(
      { _id: "bootstrap" },
      { $setOnInsert: { complete: false } },
      { upsert: true },
    ),
  ]);
  await migrateInitialSystemAdministrator();
}

async function migrateInitialSystemAdministrator(database = db) {
  const setup = database.collection("auth_setup");
  const migrationState = await setup.findOne({
    _id: "primary-system-admin-migration",
  });

  const users = database.collection("users");
  const previous = await users.findOne({ email: LEGACY_SYSTEM_ADMIN_EMAIL });
  const requested = await users.findOne({ email: SYSTEM_ADMIN_EMAIL });
  const account = requested || previous;
  if (!account) return;
  const legacyAccountNeedsDisabling = previous
    && String(previous._id) !== String(account._id)
    && previous.active !== false;
  if (
    migrationState?.managerPromotionCompleted
    && account === requested
    && account.role === "system_admin"
    && !legacyAccountNeedsDisabling
  ) return;
  if (!["manager", "system_admin", "receptionist", "doctor"].includes(account.role)) {
    throw new BusinessError(
      "The configured administrator account must have a supported staff role before promotion.",
      503,
    );
  }

  await users.updateOne(
    { _id: account._id },
    { $set: { email: SYSTEM_ADMIN_EMAIL, role: "manager" } },
  );
  await users.updateOne(
    { _id: account._id },
    {
      $set: { role: "system_admin", systemAdminSince: now() },
      $unset: { healthCentreId: "" },
    },
  );
  const auditLogs = database.collection("audit_logs");
  await auditLogs.insertOne({
    actorId: String(account._id),
    actorName: account.name,
    action: "system_admin_promoted",
    resource: "users",
    recordId: String(account._id),
    at: now(),
    details: {
      previousEmail: account.email,
      newEmail: SYSTEM_ADMIN_EMAIL,
      passwordPreserved: true,
    },
  });
  if (legacyAccountNeedsDisabling) {
    await users.updateOne(
      { _id: previous._id },
      { $set: { active: false } },
    );
    await database.collection("sessions").deleteMany({ userId: previous._id });
    await database.collection("auth_tokens").deleteMany({ userId: previous._id });
    await auditLogs.insertOne({
      actorId: String(account._id),
      actorName: account.name,
      action: "legacy_system_admin_disabled",
      resource: "users",
      recordId: String(previous._id),
      at: now(),
      details: { reason: "Replaced by the configured system administrator account." },
    });
  }
  await setup.updateOne(
    { _id: "primary-system-admin-migration" },
    {
      $set: {
        complete: true,
        managerPromotionCompleted: true,
        userId: account._id,
        completedAt: now(),
      },
    },
    { upsert: true },
  );
}

/** Execute multiple writes atomically when the server supports transactions. */
async function runAtomic(work) {
  if (!transactionsSupported) {
    return work(null);
  }
  const session = client.startSession();
  try {
    return await session.withTransaction(
      () => work(session),
      {
        readConcern: new ReadConcern("snapshot"),
        writeConcern: new WriteConcern("majority"),
      },
    );
  } finally {
    await session.endSession();
  }
}

/** Generate the next human-readable identifier for an entity collection. */
async function nextId(collectionName, session) {
  const counter = await db.collection("counters").findOneAndUpdate(
    { _id: collectionName },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after", ...sessionOptions(session) },
  );
  return ID_BASE[collectionName] + counter.seq;
}

function publicUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    healthCentreId: user.healthCentreId ?? null,
  };
}

function cookieValue(request, name) {
  const cookies = (request.headers.cookie || "").split(";");
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(cookie.slice(separator + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

function setSessionCookie(response, token, maxAge = SESSION_TTL_MS / 1000) {
  const secure = PUBLIC_BASE_URL.startsWith("https://");
  response.setHeader(
    "Set-Cookie",
    `mt_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`,
  );
}

async function currentUser(request) {
  const token = cookieValue(request, "mt_session");
  if (!token) return null;
  const session = await db.collection("sessions").findOne({
    _id: auth.hashToken(token),
    expiresAt: { $gt: now() },
  });
  if (!session) return null;
  const user = await db.collection("users").findOne({ _id: session.userId, active: true });
  return user || null;
}

async function createSession(user, response) {
  const { token, hash } = auth.createToken();
  await db.collection("sessions").insertOne({
    _id: hash,
    userId: user._id,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  setSessionCookie(response, token);
}

function requireRole(user, roles) {
  if (!user || !roles.includes(user.role)) {
    throw new BusinessError("You do not have permission to perform this action.", 403);
  }
}

function isSystemAdmin(user) {
  return Boolean(user && user.role === "system_admin");
}

function isCentreManager(user) {
  return Boolean(user && user.role === "manager");
}

function hasManagerAccess(user) {
  return isSystemAdmin(user) || isCentreManager(user);
}

function requireManagerAccess(user) {
  if (!hasManagerAccess(user)) {
    throw new BusinessError("A manager or system administrator account is required.", 403);
  }
}

function requireSystemAdmin(user) {
  if (!isSystemAdmin(user)) {
    throw new BusinessError("Only the system administrator can perform this action.", 403);
  }
}

function requireCentreAccess(user, centreId) {
  if (!isSystemAdmin(user) && user.healthCentreId !== centreId) {
    throw new BusinessError("This record belongs to a different health centre.", 403);
  }
}

function mailtoUrl(to, subject, body) {
  const recipient = encodeURIComponent(to).replace(/%40/gi, "@");
  return `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function accountActionUrl(action, token) {
  const baseUrl = PUBLIC_BASE_URL;
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch {
    throw new BusinessError("APP_BASE_URL must be a valid absolute URL.", 503);
  }
  if (!["http:", "https:"].includes(parsedBase.protocol) || parsedBase.username || parsedBase.password) {
    throw new BusinessError("APP_BASE_URL must use HTTP or HTTPS and must not contain credentials.", 503);
  }
  return `${parsedBase.origin}/#${action}=${encodeURIComponent(token)}`;
}

function accountEmailDraft(to, subject, title, message, token, action) {
  const link = accountActionUrl(action, token);
  const body = `${title}\n\n${message}\n\n${link}\n\nThis link expires soon. If you did not request this, ignore this email.`;
  return mailtoUrl(to, subject, body);
}

function getSmtpConfiguration(env = process.env) {
  const host = (env.SMTP_HOST || "").trim();
  const port = env.SMTP_PORT === undefined ? 587 : Number(env.SMTP_PORT);
  const secureValue = (env.SMTP_SECURE || "").trim().toLowerCase();
  const username = (env.SMTP_USER || "").trim();
  const password = env.SMTP_PASSWORD || "";
  const from = (env.MAIL_FROM || username).trim();
  if (!host) {
    throw new BusinessError("Configure SMTP_HOST to enable system-administrator password reset emails.", 503);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BusinessError("SMTP_PORT must be a valid port number.", 503);
  }
  if (secureValue && !["true", "false"].includes(secureValue)) {
    throw new BusinessError("SMTP_SECURE must be true or false.", 503);
  }
  if (!from) {
    throw new BusinessError("Configure MAIL_FROM or SMTP_USER to send password reset emails.", 503);
  }
  if (Boolean(username) !== Boolean(password)) {
    throw new BusinessError("Configure both SMTP_USER and SMTP_PASSWORD, or neither.", 503);
  }
  return {
    host,
    port,
    secure: secureValue ? secureValue === "true" : port === 465,
    from,
    username,
    password,
  };
}

async function createSmtpMailer(env = process.env) {
  const config = getSmtpConfiguration(env);
  const { SMTPClient } = await import("emailjs");
  const options = {
    host: config.host,
    port: config.port,
    ssl: config.secure,
    tls: !config.secure,
  };
  if (config.username) {
    options.user = config.username;
    options.password = config.password;
  }
  return {
    from: config.from,
    transport: new SMTPClient(options),
  };
}

async function sendSystemAdminPasswordReset(user, database = db, smtpFactory = createSmtpMailer) {
  const mailer = await smtpFactory();
  const reset = await issueSystemAdminPasswordReset(user, database);
  if (!reset) return false;
  try {
    await mailer.transport.sendAsync({
      from: mailer.from,
      to: user.email,
      subject: "Reset your MedTrack password",
      text: `A password reset was requested for your MedTrack administrator account. Use this one-time link to choose a new password:\n\n${reset.resetUrl}\n\nIf you did not request this, ignore this email.`,
    });
  } catch (error) {
    await reset.tokens.deleteOne({ _id: reset.hash, purpose: "password-reset" });
    throw error;
  }
  return true;
}

async function issueSystemAdminPasswordReset(user, database = db) {
  const tokens = database.collection("auth_tokens");
  const recentRequest = await tokens.findOne({
    purpose: "password-reset",
    userId: user._id,
    requestedAt: { $gt: new Date(Date.now() - 2 * 60 * 1000) },
  });
  if (recentRequest) return null;
  const { token, hash } = auth.createToken();
  const resetUrl = accountActionUrl("reset", token);
  await tokens.deleteMany({ purpose: "password-reset", userId: user._id });
  await tokens.insertOne({
    _id: hash,
    purpose: "password-reset",
    userId: user._id,
    requestedAt: now(),
    expiresAt: new Date(Date.now() + RESET_TTL_MS),
  });
  return { hash, resetUrl, token, tokens };
}

async function draftSystemAdminPasswordReset(user, database = db) {
  const reset = await issueSystemAdminPasswordReset(user, database);
  if (!reset) return null;
  return accountEmailDraft(
    user.email,
    "Reset your MedTrack password",
    "Reset your MedTrack password",
    "Use this one-time link to choose a new password for your administrator account.",
    reset.token,
    "reset",
  );
}

async function requestPasswordReset(user, manager) {
  const { token, hash } = auth.createToken();
  const isStaff = user.role !== "manager" && user.role !== "system_admin";
  const mailtoUrl = accountEmailDraft(
    manager.email,
    isStaff ? "Staff password reset" : "Manager account password reset",
    isStaff ? "Staff password reset link" : "Manager password reset link",
    isStaff
      ? `A manager requested a password reset for ${user.name} (${user.email}). Set a new password and share it with the staff member through a trusted channel.`
      : `A manager requested a password reset for ${user.name} (${user.email}).`,
    token,
    "reset",
  );
  await db.collection("auth_tokens").deleteMany({ purpose: "password-reset", userId: user._id });
  await db.collection("auth_tokens").insertOne({
    _id: hash,
    purpose: "password-reset",
    userId: user._id,
    expiresAt: new Date(Date.now() + RESET_TTL_MS),
  });
  return mailtoUrl;
}

async function passwordResetRequestDraft(
  email,
  database = db,
  smtpFactory = createSmtpMailer,
  localRequest = false,
  env = process.env,
) {
  const managerAccount = await database.collection("users").findOne({
    email,
    role: { $in: ["manager", "system_admin"] },
    active: true,
  });
  if (managerAccount?.role === "system_admin") {
    if (!(env.SMTP_HOST || "").trim()) {
      if (!localRequest) {
        throw new BusinessError("Configure SMTP to send administrator reset links to remote users.", 503);
      }
      const mailto = await draftSystemAdminPasswordReset(managerAccount, database);
      if (!mailto) {
        return {
          message: "A reset link was requested recently. Check your inbox or existing email draft, or try again in two minutes.",
        };
      }
      return {
        mailtoUrl: mailto,
        message: "Open the email app and send the reset link to your administrator email.",
      };
    }
    await sendSystemAdminPasswordReset(managerAccount, database, smtpFactory);
    return {
      message: "If a reset was not already requested recently, instructions have been sent to the administrator email.",
    };
  }
  const filter = { role: "system_admin", active: true };
  if (managerAccount) filter._id = { $ne: managerAccount._id };
  const manager = await database.collection("users")
    .find(filter)
    .sort({ createdAt: 1 })
    .limit(1)
    .next();
  if (!manager) {
    throw new BusinessError("Ask the system administrator to restore access to this account.", 503);
  }
  const subject = "Medicine Tracking System password reset request";
  const body = `Please review a password reset request for the account ${email}. If it belongs to MedTrack, sign in and create a reset link from Staff accounts. This request does not contain a password reset link.`;
  return {
    mailtoUrl: mailtoUrl(manager.email, subject, body),
    message: "Open your mail app and send this request. The system administrator must create the reset link from Staff accounts.",
  };
}

function isLoopbackRequest(request) {
  const address = request.socket.remoteAddress;
  let publicHost = "";
  try {
    publicHost = new URL(PUBLIC_BASE_URL).hostname;
  } catch {
    return false;
  }
  const loopbackHosts = ["127.0.0.1", "localhost", "[::1]"];
  return HOST === "127.0.0.1"
    && loopbackHosts.includes(publicHost)
    && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
}

async function routeAuth(request, response, parts, body) {
  const method = request.method;
  const route = parts.join("/");
  if (method === "GET" && route === "auth/status") {
    return sendJson(response, 200, {
      initialized: await db.collection("users").countDocuments({
        role: { $in: ["system_admin", "manager"] },
      }) > 0,
    });
  }
  if (method === "POST" && route === "auth/bootstrap") {
    const setup = await db.collection("auth_setup").updateOne(
      { _id: "bootstrap", complete: false },
      { $set: { complete: true } },
    );
    if (!setup.modifiedCount) throw new BusinessError("Initial system administrator setup has already been completed.", 409);
    try {
      const email = auth.normalizeEmail(body.email);
      const passwordHash = await auth.hashPassword(body.password);
      const user = {
        name: text(body.name, "Name", 2),
        email,
        passwordHash,
        role: "system_admin",
        active: true,
        createdAt: now(),
      };
      const result = await db.collection("users").insertOne(user);
      user._id = result.insertedId;
      await writeAuditLog(user, "bootstrap", "users", String(user._id), {
        email,
        role: "system_admin",
      });
      await createSession(user, response);
      return sendJson(response, 201, { user: publicUser(user) });
    } catch (error) {
      await db.collection("auth_setup").updateOne({ _id: "bootstrap" }, { $set: { complete: false } });
      throw error;
    }
  }
  if (method === "POST" && route === "auth/login") {
    const email = auth.normalizeEmail(body.email);
    const user = await db.collection("users").findOne({ email, active: true });
    const valid = user && await auth.verifyPassword(body.password, user.passwordHash);
    if (!valid) throw new BusinessError("Email or password is incorrect.", 401);
    await createSession(user, response);
    return sendJson(response, 200, { user: publicUser(user) });
  }
  if (method === "GET" && route === "auth/me") {
    const user = await currentUser(request);
    if (!user) throw new BusinessError("Sign in to continue.", 401);
    return sendJson(response, 200, { user: publicUser(user) });
  }
  if (method === "POST" && route === "auth/logout") {
    const token = cookieValue(request, "mt_session");
    if (token) await db.collection("sessions").deleteOne({ _id: auth.hashToken(token) });
    setSessionCookie(response, "", 0);
    return sendJson(response, 200, { ok: true });
  }
  if (method === "POST" && route === "auth/invitations") {
    const manager = await currentUser(request);
    requireManagerAccess(manager);
    const email = auth.normalizeEmail(body.email);
    const name = text(body.name, "Name", 2);
    const roles = isSystemAdmin(manager) ? ["manager"] : ["receptionist", "doctor"];
    const role = choice(body.role, roles, "Role");
    const healthCentreId = isSystemAdmin(manager)
      ? integer(body.healthCentreId, "Health centre", { minimum: 0 })
      : manager.healthCentreId;
    if (!Number.isSafeInteger(healthCentreId)) {
      throw new BusinessError("Assign this manager account to a health centre before inviting staff.", 409);
    }
    await requireDocument("healthcentres", healthCentreId, "Health centre");
    if (await db.collection("users").findOne({ email })) {
      throw new BusinessError("An account already uses this email address.", 409);
    }
    const { token, hash } = auth.createToken();
    await db.collection("auth_tokens").deleteMany({ purpose: "invitation", email });
    const invitation = {
      _id: hash,
      purpose: "invitation",
      email,
      name,
      role,
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    };
    invitation.healthCentreId = healthCentreId;
    await db.collection("auth_tokens").insertOne(invitation);
    try {
      const mailtoUrl = accountEmailDraft(
        email,
        "Your MedTrack account invitation",
        "You have been invited to MedTrack",
        `Hello ${name}, set a password to activate your ${role} account.`,
        token,
        "invite",
      );
      await writeAuditLog(manager, "invite", "users", email, {
        role,
        healthCentreId,
      });
      return sendJson(response, 202, {
        ok: true,
        mailtoUrl,
        message: "Open the email draft, review it, and send the invitation.",
      });
    } catch (error) {
      await db.collection("auth_tokens").deleteOne({ _id: hash });
      throw error;
    }
  }
  if (method === "POST" && route === "auth/accept-invitation") {
    const tokenHash = auth.hashToken(body.token);
    const invitation = await db.collection("auth_tokens").findOne({
      _id: tokenHash,
      purpose: "invitation",
      expiresAt: { $gt: now() },
    });
    if (!invitation) throw new BusinessError("This invitation is invalid or has expired.", 400);
    const user = {
      name: invitation.name,
      email: invitation.email,
      passwordHash: await auth.hashPassword(body.password),
      role: invitation.role,
      active: true,
      createdAt: now(),
    };
    if (invitation.healthCentreId !== undefined) user.healthCentreId = invitation.healthCentreId;
    const result = await db.collection("users").insertOne(user);
    user._id = result.insertedId;
    await db.collection("auth_tokens").deleteOne({ _id: invitation._id });
    await createSession(user, response);
    return sendJson(response, 201, { user: publicUser(user) });
  }
  if (method === "POST" && route === "auth/forgot-password") {
    const email = auth.normalizeEmail(body.email);
    const resetRequest = await passwordResetRequestDraft(
      email,
      db,
      createSmtpMailer,
      isLoopbackRequest(request),
    );
    return sendJson(response, 202, { ok: true, ...resetRequest });
  }
  if (method === "POST" && route === "auth/reset-password") {
    const tokenHash = auth.hashToken(body.token);
    const reset = await db.collection("auth_tokens").findOne({
      _id: tokenHash,
      purpose: "password-reset",
      expiresAt: { $gt: now() },
    });
    if (!reset) throw new BusinessError("This password reset link is invalid or has expired.", 400);
    const sessionUser = await currentUser(request);
    const selfReset = Boolean(sessionUser && String(sessionUser._id) === String(reset.userId));
    const target = await db.collection("users").findOne({ _id: reset.userId, active: true });
    if (!target) throw new BusinessError("The account for this reset link is no longer active.", 400);
    const consumed = await db.collection("auth_tokens").deleteOne({
      _id: reset._id,
      purpose: "password-reset",
      expiresAt: { $gt: now() },
    });
    if (!consumed.deletedCount) throw new BusinessError("This password reset link has already been used.", 400);
    const update = await db.collection("users").updateOne(
      { _id: reset.userId, active: true },
      { $set: { passwordHash: await auth.hashPassword(body.password) } },
    );
    if (!update.matchedCount) throw new BusinessError("The account for this reset link is no longer active.", 400);
    await db.collection("auth_tokens").deleteMany({ userId: reset.userId, purpose: "password-reset" });
    await db.collection("sessions").deleteMany({ userId: reset.userId });
    if (selfReset) setSessionCookie(response, "", 0);
    return sendJson(response, 200, {
      ok: true,
      selfReset,
      systemAdmin: target.role === "system_admin",
    });
  }
  if (method === "POST" && route === "auth/change-email") {
    const user = await currentUser(request);
    if (!user) throw new BusinessError("Sign in to continue.", 401);
    if (!await auth.verifyPassword(body.password, user.passwordHash)) {
      throw new BusinessError("Password is incorrect.", 401);
    }
    const email = auth.normalizeEmail(body.email);
    if (await db.collection("users").findOne({ email, _id: { $ne: user._id } })) {
      throw new BusinessError("An account already uses this email address.", 409);
    }
    const { token, hash } = auth.createToken();
    const mailtoUrl = accountEmailDraft(
      email,
      "Confirm your MedTrack email",
      "Confirm your email address",
      "Use this link to update your account email.",
      token,
      "email-change",
    );
    await db.collection("auth_tokens").deleteMany({ purpose: "email-change", userId: user._id });
    await db.collection("auth_tokens").insertOne({
      _id: hash,
      purpose: "email-change",
      userId: user._id,
      email,
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    });
    return sendJson(response, 202, {
      ok: true,
      mailtoUrl,
      message: "Open the email draft, review it, and send the confirmation link.",
    });
  }
  if (method === "POST" && route === "auth/confirm-email") {
    const tokenHash = auth.hashToken(body.token);
    const change = await db.collection("auth_tokens").findOne({
      _id: tokenHash,
      purpose: "email-change",
      expiresAt: { $gt: now() },
    });
    if (!change) throw new BusinessError("This email confirmation link is invalid or has expired.", 400);
    await db.collection("users").updateOne({ _id: change.userId }, { $set: { email: change.email } });
    await db.collection("auth_tokens").deleteMany({ userId: change.userId, purpose: "email-change" });
    return sendJson(response, 200, { ok: true });
  }
  throw new BusinessError("The requested account route does not exist.", 404);
}

/** Check that a referenced document exists before a write. */
async function requireDocument(collectionName, id, label, session) {
  const document = await db.collection(collectionName).findOne(
    { _id: id },
    { projection: { _id: 1 }, ...sessionOptions(session) },
  );
  if (!document) {
    throw new BusinessError(`${label} with name/ID ${id} does not exist.`);
  }
}

/** Validate submitted fields and build the stored health-centre document. */
function buildHealthCentre(input) {
  return {
    name: text(input.name, "Name", 2),
    district: text(input.district, "District", 2),
    level: choice(input.level, LEVELS, "Health-centre level"),
    location: {
      type: "Point",
      coordinates: [
        coordinate(input.longitude, "Longitude", -180, 180),
        coordinate(input.latitude, "Latitude", -90, 90),
      ],
    },
  };
}

/** Validate medicine details, including its type and reorder threshold. */
function buildMedicine(input) {
  return {
    name: text(input.name, "Name", 2),
    category: choice(input.category, CATEGORIES, "Category"),
    unit: choice(input.unit, UNITS, "Medicine type"),
    minLevel: integer(input.minLevel, "Minimum quantity", { minimum: 0 }),
  };
}

/** Validate supplier details and normalize the medicines it can supply. */
function buildSupplier(input) {
  if (!Array.isArray(input.supplies)) {
    throw new BusinessError("Choose one or more medicines supplied.");
  }
  return {
    name: text(input.name, "Name", 2),
    contact: text(input.contact, "Contact"),
    supplies: [...new Set(input.supplies.map((id) => integer(id, "Medicine ID", { minimum: 0 })))],
  };
}

const REQUEST_STATUS_TRANSITIONS = {
  pending: ["approved", "rejected", "cancelled"],
  approved: ["in_progress", "completed", "cancelled"],
  in_progress: ["completed", "cancelled"],
  rejected: [],
  completed: [],
  cancelled: [],
};

/** Validate a supplier or inter-centre request and initialize its progress history. */
function buildRequest(input, manager, recipientName) {
  const requestType = choice(input.requestType, ["supplier", "transfer"], "Request type");
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 1 });
  const recipientEmail = requestType === "supplier" ? auth.normalizeEmail(input.recipientEmail) : null;
  const at = now();
  const request = {
    _id: crypto.randomUUID(),
    requestType,
    medicineId,
    quantity,
    recipientName: text(recipientName, "Recipient", 2),
    status: "pending",
    createdById: String(manager._id),
    createdByName: manager.name,
    createdAt: at,
    updatedAt: at,
    history: [{
      status: "pending",
      at,
      by: String(manager._id),
      byName: manager.name,
      note: "Request submitted.",
    }],
  };
  if (requestType === "supplier") {
    request.recipientEmail = recipientEmail;
    request.supplierId = integer(input.supplierId, "Supplier", { minimum: 0 });
    request.centreId = integer(input.centreId, "Health centre", { minimum: 0 });
  } else {
    request.sourceCentreId = integer(input.sourceCentreId, "Source health centre", { minimum: 0 });
    request.destinationCentreId = integer(input.destinationCentreId, "Destination health centre", { minimum: 0 });
    if (request.sourceCentreId === request.destinationCentreId) {
      throw new BusinessError("Source and destination health centres must be different.");
    }
  }
  return request;
}

function requestsVisibleTo(user) {
  if (isSystemAdmin(user)) return {};
  if (user.healthCentreId == null) return {};
  return {
    $or: [
      { createdById: String(user._id) },
      { requestType: "supplier", centreId: user.healthCentreId },
      { requestType: "transfer", sourceCentreId: user.healthCentreId },
      { requestType: "transfer", destinationCentreId: user.healthCentreId },
    ],
  };
}

function canUpdateRequestStatus(user, request, status) {
  if (!hasManagerAccess(user)) return false;
  if (isSystemAdmin(user)) return true;
  if (user.healthCentreId == null) return false;
  const isCreator = request.createdById === String(user._id);
  if (request.requestType === "transfer") {
    const isSourceManager = user.healthCentreId === request.sourceCentreId;
    const isDestinationManager = user.healthCentreId === request.destinationCentreId;
    return (["approved", "rejected", "in_progress"].includes(status) && isDestinationManager)
      || (["completed", "cancelled"].includes(status) && (isSourceManager || isCreator));
  }
  return isCreator || user.healthCentreId === request.centreId;
}

/** Return an aggregation that joins stock to medicine and health-centre names. */
function stockPipeline(match = null) {
  const pipeline = [
    {
      $lookup: {
        from: "healthcentres",
        localField: "centreId",
        foreignField: "_id",
        as: "centreDocument",
      },
    },
    {
      $lookup: {
        from: "medicines",
        localField: "medicineId",
        foreignField: "_id",
        as: "medicineDocument",
      },
    },
    { $unwind: "$centreDocument" },
    { $unwind: "$medicineDocument" },
    {
      $project: {
        _id: 0,
        centreId: 1,
        centre: "$centreDocument.name",
        medicineId: 1,
        medicine: "$medicineDocument.name",
        category: "$medicineDocument.category",
        unit: "$medicineDocument.unit",
        quantity: 1,
        minLevel: "$medicineDocument.minLevel",
        expiry: 1,
        quarantinedAt: 1,
      },
    },
  ];
  if (match) pipeline.push({ $match: match });
  pipeline.push({ $sort: { centreId: 1, medicineId: 1 } });
  return pipeline;
}

/** Return stock rows decorated with low-stock, expired, and expiry-window flags. */
function decorateStock(records) {
  const current = utcDayStart(now());
  const cutoff = current.getTime() + 90 * 24 * 60 * 60 * 1000;
  return records.map((record) => {
    const expiresAt = utcDayStart(record.expiry).getTime();
    const flags = [];
    if (record.quantity < record.minLevel) flags.push("LOW");
    if (expiresAt < current.getTime()) flags.push("EXPIRED");
    else if (expiresAt <= cutoff) flags.push("EXPIRING");
    return { ...record, expiry: new Date(record.expiry), flags };
  });
}

async function listStockRecords(user, filter = "all", search = "", database = db) {
  const scope = isSystemAdmin(user) ? null : { centreId: user.healthCentreId };
  const active = decorateStock(
    await database.collection("stockrecords").aggregate(stockPipeline(scope)).toArray(),
  );
  const quarantined = filter === "expired"
    ? (await database.collection("expired_stock").aggregate(stockPipeline(scope)).toArray())
      .map((record) => ({ ...record, expiry: new Date(record.expiry), flags: ["EXPIRED"], quarantined: true }))
    : [];
  const searchTerm = search.trim().toLocaleLowerCase();
  return [...active, ...quarantined].filter((record) => {
    const filterMatch = filter === "all" || record.flags.includes(filter.toUpperCase());
    const searchMatch = !searchTerm
      || record.centre.toLocaleLowerCase().includes(searchTerm)
      || record.medicine.toLocaleLowerCase().includes(searchTerm);
    return filterMatch && searchMatch;
  });
}

async function listQuarantinedStock(user, database = db) {
  const scope = isSystemAdmin(user) ? null : { centreId: user.healthCentreId };
  const records = await database.collection("expired_stock")
    .aggregate(stockPipeline(scope))
    .toArray();
  return records.map((record) => ({
    ...record,
    expiry: new Date(record.expiry),
    quarantinedAt: new Date(record.quarantinedAt),
    flags: ["EXPIRED"],
    quarantined: true,
  }));
}

/** Write a stock movement audit record within the caller's transaction. */
async function logMovement(session, type, medicineId, quantity, extra = {}, database = db) {
  await database.collection("stock_movements").insertOne(
    { type, medicineId, quantity, at: now(), ...extra },
    sessionOptions(session),
  );
}

/** Decrement stock only when enough units are available. */
async function takeStock(session, centreId, medicineId, quantity, { unexpired = false } = {}) {
  const filter = { centreId, medicineId, quantity: { $gte: quantity } };
  if (unexpired) filter.expiry = { $gte: utcDayStart(now()) };
  const result = await db.collection("stockrecords").updateOne(
    filter,
    { $inc: { quantity: -quantity }, $set: { recorded: now() } },
    sessionOptions(session),
  );
  if (!result.matchedCount) {
    throw new BusinessError(`Not enough stock of medicine ${medicineId} at centre ${centreId}.`);
  }
}

async function quarantineExpiredStock(session, record, database = db) {
  const expiredStock = database.collection("expired_stock");
  const archived = await expiredStock.updateOne(
    { _id: record._id },
    { $setOnInsert: { ...record, quarantinedAt: now() } },
    { upsert: true, ...sessionOptions(session) },
  );
  const removed = await database.collection("stockrecords").deleteOne(
    {
      _id: record._id,
      centreId: record.centreId,
      medicineId: record.medicineId,
      quantity: record.quantity,
      expiry: record.expiry,
    },
    sessionOptions(session),
  );
  if (!removed.deletedCount) {
    if (!session && archived.upsertedCount) {
      await expiredStock.deleteOne({ _id: record._id });
    }
    throw new BusinessError("Stock changed while expired units were being quarantined.", 409);
  }
  await logMovement(
    session,
    "EXPIRE",
    record.medicineId,
    record.quantity,
    { centreId: record.centreId, reason: "expired_stock_quarantined" },
    database,
  );
}

/** Add valid stock and quarantine an expired record before replenishing it. */
async function putStock(session, centreId, medicineId, quantity, expiry, database = db) {
  const stock = database.collection("stockrecords");
  const existing = await stock.findOne({ centreId, medicineId }, sessionOptions(session));
  if (existing && utcDayStart(existing.expiry) < utcDayStart(now()) && existing.quantity > 0) {
    await quarantineExpiredStock(session, existing, database);
  } else if (existing && utcDayStart(existing.expiry) < utcDayStart(now())) {
    await stock.deleteOne({ _id: existing._id }, sessionOptions(session));
  }

  await stock.updateOne(
    { centreId, medicineId },
    {
      $inc: { quantity },
      $set: { recorded: now() },
      $min: { expiry },
      $setOnInsert: { centreId, medicineId },
    },
    { upsert: true, ...sessionOptions(session) },
  );
}

/** Build the sample records used by the optional demo-data action. */
function sampleData() {
  const point = (longitude, latitude) => ({
    type: "Point",
    coordinates: [longitude, latitude],
  });
  const day = (value) => new Date(`${value}T00:00:00.000Z`);
  return {
    healthcentres: [
      { _id: 1, name: "Kasana HC III", district: "Luwero", level: "HC III", location: point(32.50, 0.84) },
      { _id: 2, name: "Bombo HC IV", district: "Luwero", level: "HC IV", location: point(32.53, 0.58) },
      { _id: 3, name: "Wobulenzi HC IV", district: "Luwero", level: "HC IV", location: point(32.48, 0.72) },
      { _id: 4, name: "Kiwoko HC III", district: "Nakaseke", level: "HC III", location: point(32.40, 0.89) },
      { _id: 5, name: "Zirobwe HC II", district: "Luwero", level: "HC II", location: point(32.60, 0.67) },
    ],
    medicines: [
      { _id: 101, name: "Coartem", category: "Antimalarial", unit: "tablets", minLevel: 200 },
      { _id: 102, name: "Amoxicillin", category: "Antibiotic", unit: "capsules", minLevel: 300 },
      { _id: 103, name: "Paracetamol", category: "Painkiller", unit: "tablets", minLevel: 500 },
      { _id: 104, name: "ORS Sachets", category: "Rehydration", unit: "sachets", minLevel: 150 },
      { _id: 105, name: "Cotrimoxazole", category: "Antibiotic", unit: "tablets", minLevel: 250 },
    ],
    suppliers: [
      { _id: 201, name: "National Medical Stores", contact: "+256700000001", supplies: [101, 102, 103, 104, 105] },
      { _id: 202, name: "Joint Medical Store", contact: "+256700000002", supplies: [101, 102, 105] },
      { _id: 203, name: "Kampala Pharma Ltd", contact: "+256700000003", supplies: [102, 103] },
      { _id: 204, name: "Rehydrate Uganda", contact: "+256700000004", supplies: [104] },
      { _id: 205, name: "Mulago Wholesale Pharmacy", contact: "+256700000005", supplies: [103, 105] },
    ],
    stockrecords: [
      { centreId: 1, medicineId: 101, quantity: 80, expiry: day("2027-03-01") },
      { centreId: 1, medicineId: 102, quantity: 450, expiry: day("2027-06-15") },
      { centreId: 2, medicineId: 101, quantity: 600, expiry: day("2027-08-20") },
      { centreId: 2, medicineId: 103, quantity: 90, expiry: day("2026-12-10") },
      { centreId: 3, medicineId: 104, quantity: 300, expiry: day("2027-01-30") },
      { centreId: 4, medicineId: 105, quantity: 60, expiry: day("2026-11-25") },
      { centreId: 5, medicineId: 101, quantity: 40, expiry: day("2027-02-14") },
      { centreId: 5, medicineId: 102, quantity: 700, expiry: day("2027-09-09") },
    ],
  };
}

/** Insert demo documents only into collections that are currently empty. */
async function seedDatabase() {
  const data = sampleData();
  for (const [name, documents] of Object.entries(data)) {
    const collection = db.collection(name);
    if (await collection.countDocuments({}) === 0) {
      const withRecordedAt = name === "stockrecords"
        ? documents.map((document) => ({ ...document, recorded: now() }))
        : documents;
      await collection.insertMany(withRecordedAt);
    }
  }
  for (const [name, sequence] of Object.entries({
    healthcentres: 5,
    medicines: 5,
    suppliers: 5,
  })) {
    await db.collection("counters").updateOne(
      { _id: name },
      { $max: { seq: sequence } },
      { upsert: true },
    );
  }
}

/** Read a bounded JSON request body and reject malformed or oversized input. */
async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new BusinessError("Request body exceeds the 1 MB limit.");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BusinessError("Request body must contain valid JSON.");
  }
}

/** Return the JSON response and consistent no-cache headers. */
function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

/** Return the static browser application. */
function sendApp(response) {
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self' 'unsafe-inline' blob:; connect-src 'self';",
  });
  response.end(APP_HTML);
}

/** Convert MongoDB duplicate-key errors into a client-safe conflict response. */
function normalizeError(error) {
  if (error?.code === 11000) {
    return { status: 409, message: "A record with that name or centre/medicine pair already exists." };
  }
  if (error instanceof BusinessError) {
    return { status: error.statusCode, message: error.message };
  }
  if (error instanceof auth.AuthValidationError) {
    return { status: 400, message: error.message };
  }
  if (error?.name === "MongoServerError" && error.code === 121) {
    return { status: 400, message: "The submitted record does not satisfy the database validation rules." };
  }
  return { status: 500, message: "The request could not be completed. Check the server console for details." };
}

/** Filter an entity list with an escaped, case-insensitive name search. */
function escapedRegex(value) {
  return new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}

/** List the supported entity collection names used by generic CRUD routes. */
function entityCollection(name) {
  if (!Object.hasOwn(ID_BASE, name)) {
    throw new BusinessError("Unknown record type.");
  }
  return db.collection(name);
}

function archiveMetadata(resource, record, actor) {
  const centreId = record.healthCentreId ?? record.centreId
    ?? (resource === "healthcentres" ? record._id : undefined);
  return {
    _id: crypto.randomUUID(),
    resource,
    recordId: record._id,
    record: { ...record },
    deletedAt: now(),
    deletedById: String(actor._id),
    deletedByName: actor.name,
    ...(centreId === undefined ? {} : { healthCentreId: centreId }),
  };
}

async function writeAuditLog(actor, action, resource, recordId, details = {}, session, database = db) {
  await database.collection("audit_logs").insertOne({
    actorId: String(actor._id),
    actorName: actor.name,
    action,
    resource,
    ...(recordId === undefined ? {} : { recordId }),
    ...(actor.healthCentreId === undefined ? {} : { healthCentreId: actor.healthCentreId }),
    at: now(),
    details,
  }, sessionOptions(session));
}

async function archiveAndDelete(resource, record, actor, session) {
  const archive = archiveMetadata(resource, record, actor);
  await db.collection("record_archive").insertOne(archive, sessionOptions(session));
  try {
    const result = await db.collection(resource).deleteOne(
      { _id: record._id },
      sessionOptions(session),
    );
    if (!result.deletedCount) {
      throw new BusinessError("The record changed before it could be archived.", 409);
    }
  } catch (error) {
    if (!session) await db.collection("record_archive").deleteOne({ _id: archive._id });
    throw error;
  }
  return archive;
}

/** Require a medicines or centres document and return it for subsequent checks. */
async function findRequired(collectionName, id, label, session) {
  const document = await db.collection(collectionName).findOne(
    { _id: id },
    sessionOptions(session),
  );
  if (!document) throw new BusinessError(`${label} not found.`);
  return document;
}

/** Return the current stock, joined entity lists, and dashboard data. */
async function dashboardData(user = null) {
  const centreFilter = user && !isSystemAdmin(user)
    ? { _id: user.healthCentreId }
    : {};
  const stockFilter = user && !isSystemAdmin(user)
    ? { centreId: user.healthCentreId }
    : null;
  const movementFilter = user && !isSystemAdmin(user)
    ? { centreId: user.healthCentreId }
    : {};
  const [centres, medicines, suppliers, rawStock, movements] = await Promise.all([
    db.collection("healthcentres").find(centreFilter).sort({ _id: 1 }).toArray(),
    db.collection("medicines").find({}).sort({ _id: 1 }).toArray(),
    db.collection("suppliers").find({}).sort({ _id: 1 }).toArray(),
    db.collection("stockrecords").aggregate(stockPipeline(stockFilter)).toArray(),
    db.collection("stock_movements").find(movementFilter).sort({ at: -1 }).limit(10).toArray(),
  ]);
  const stock = decorateStock(rawStock);
  const current = now();
  const low = stock.filter((record) => record.flags.includes("LOW"));
  const expired = stock.filter((record) => record.flags.includes("EXPIRED"));
  const expiring = stock.filter((record) => record.flags.includes("EXPIRING"));
  const quantities = new Map();
  for (const record of rawStock) {
    quantities.set(record.medicineId, (quantities.get(record.medicineId) || 0) + record.quantity);
  }
  const chart = medicines.map((medicine) => ({
    medicineId: medicine._id,
    name: medicine.name,
    unit: medicine.unit,
    quantity: quantities.get(medicine._id) || 0,
  }));
  return {
    centres,
    medicines,
    suppliers,
    stock,
    movements,
    transactionsSupported,
    totals: {
      centres: centres.length,
      medicines: medicines.length,
      suppliers: suppliers.length,
      stockRecords: stock.length,
      units: rawStock.reduce((sum, record) => sum + record.quantity, 0),
      low: low.length,
      expired: expired.length,
      expiring: expiring.length,
      alerts: low.length + expired.length + expiring.length,
    },
    chart,
    alerts: [...low, ...expired, ...expiring].slice(0, 30),
  };
}

function buildPatient(input, healthCentreId) {
  const dateOfBirth = dateValue(input.dateOfBirth, "Date of birth");
  if (dateOfBirth > now()) throw new BusinessError("Date of birth cannot be in the future.");
  const optional = (value, label) => {
    if (value == null || value === "") return "";
    return text(value, label);
  };
  return {
    name: text(input.name, "Patient name", 2),
    gender: choice(input.gender, ["Female", "Male", "Other"], "Gender"),
    dateOfBirth,
    phone: optional(input.phone, "Phone"),
    address: optional(input.address, "Address"),
    allergies: optional(input.allergies, "Allergies"),
    healthCentreId,
    createdAt: now(),
  };
}

async function patientById(user, patientId) {
  const id = integer(patientId, "Patient ID", { minimum: 0 });
  const filter = isSystemAdmin(user)
    ? { _id: id }
    : { _id: id, healthCentreId: user.healthCentreId };
  const patient = await db.collection("patients").findOne(filter);
  if (!patient) throw new BusinessError("Patient not found at your health centre.", 404);
  return patient;
}

async function addPatientVisit(user, patientId, input) {
  requireRole(user, ["doctor"]);
  const id = integer(patientId, "Patient ID", { minimum: 0 });
  const patient = await patientById(user, id);
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 1 });
  const medicine = await findRequired("medicines", medicineId, "Medicine");
  const visit = {
    _id: crypto.randomUUID(),
    patientId: id,
    healthCentreId: user.healthCentreId,
    doctorId: String(user._id),
    doctorName: user.name,
    complaint: text(input.complaint, "Presenting complaint"),
    diagnosis: text(input.diagnosis, "Diagnosis"),
    report: text(input.report, "Doctor's report"),
    medication: {
      medicineId,
      name: medicine.name,
      unit: medicine.unit,
      quantity,
      dosage: text(input.dosage, "Dosage"),
    },
    at: now(),
  };

  const saveVisit = async (session) => {
    await takeStock(session, patient.healthCentreId, medicineId, quantity, { unexpired: true });
    await db.collection("patient_visits").insertOne(visit, sessionOptions(session));
    await logMovement(session, "DISPENSE", medicineId, quantity, {
      centreId: patient.healthCentreId,
      patientRef: String(id),
      patientId: id,
      visitId: visit._id,
    });
  };

  if (transactionsSupported) {
    await runAtomic(saveVisit);
  } else {
    await takeStock(null, patient.healthCentreId, medicineId, quantity, { unexpired: true });
    try {
      await db.collection("patient_visits").insertOne(visit);
      await logMovement(null, "DISPENSE", medicineId, quantity, {
        centreId: patient.healthCentreId,
        patientRef: String(id),
        patientId: id,
        visitId: visit._id,
      });
    } catch (error) {
      await db.collection("patient_visits").deleteOne({ _id: visit._id });
      await db.collection("stockrecords").updateOne(
        { centreId: patient.healthCentreId, medicineId },
        { $inc: { quantity }, $set: { recorded: now() } },
      );
      throw error;
    }
  }
  return visit;
}

async function patientDetails(user, patientId) {
  const patient = await patientById(user, patientId);
  const visits = await db.collection("patient_visits")
    .find({ patientId: patient._id })
    .sort({ at: -1 })
    .limit(200)
    .toArray();
  return { ...patient, visits };
}

/** Create a stock movement for a dispense and reduce on-hand inventory. */
async function dispenseMedicine(input) {
  const centreId = integer(input.centreId, "Health centre", { minimum: 0 });
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 1 });
  const patientRef = text(input.patientRef, "Patient reference");
  await runAtomic(async (session) => {
    await requireDocument("healthcentres", centreId, "Health centre", session);
    await requireDocument("medicines", medicineId, "Medicine", session);
    await takeStock(session, centreId, medicineId, quantity, { unexpired: true });
    await logMovement(session, "DISPENSE", medicineId, quantity, { centreId, patientRef });
  });
}

/** Receive supplier stock, update inventory, and store its audit record. */
async function receiveDelivery(input) {
  const supplierId = integer(input.supplierId, "Supplier", { minimum: 0 });
  const centreId = integer(input.centreId, "Health centre", { minimum: 0 });
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 1 });
  const expiry = dateValue(input.expiry, "Expiry date");
  if (utcDayStart(expiry) < utcDayStart(now())) {
    throw new BusinessError("Cannot receive stock that is already expired.");
  }
  await runAtomic(async (session) => {
    const supplier = await findRequired("suppliers", supplierId, "Supplier", session);
    if (!supplier.supplies.includes(medicineId)) {
      throw new BusinessError(`${supplier.name} does not supply the selected medicine.`);
    }
    await requireDocument("healthcentres", centreId, "Health centre", session);
    await requireDocument("medicines", medicineId, "Medicine", session);
    await putStock(session, centreId, medicineId, quantity, expiry);
    await logMovement(session, "RECEIVE", medicineId, quantity, { centreId, supplierId });
  });
}

/** Transfer stock between distinct centres without leaving a partial update. */
async function transferStock(input) {
  const sourceId = integer(input.sourceId, "Source health centre", { minimum: 0 });
  const destinationId = integer(input.destinationId, "Destination health centre", { minimum: 0 });
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 1 });
  if (sourceId === destinationId) {
    throw new BusinessError("Source and destination health centres must be different.");
  }
  await runAtomic(async (session) => {
    await requireDocument("healthcentres", sourceId, "Source health centre", session);
    await requireDocument("healthcentres", destinationId, "Destination health centre", session);
    await requireDocument("medicines", medicineId, "Medicine", session);
    const source = await db.collection("stockrecords").findOne(
      { centreId: sourceId, medicineId },
      sessionOptions(session),
    );
    if (!source) throw new BusinessError("The source health centre has no record for this medicine.");
    await takeStock(session, sourceId, medicineId, quantity, { unexpired: true });
    await putStock(session, destinationId, medicineId, quantity, source.expiry);
    await logMovement(session, "TRANSFER", medicineId, quantity, {
      fromCentreId: sourceId,
      toCentreId: destinationId,
    });
  });
}

/** Prove that a simulated mid-transfer failure leaves replica-set stock unchanged. */
async function demonstrateRollback(input) {
  if (!transactionsSupported) {
    throw new BusinessError("Rollback demonstration requires MongoDB replica-set transactions.");
  }
  const sourceId = integer(input.sourceId, "Source health centre", { minimum: 0 });
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 1 });
  const sourceFilter = { centreId: sourceId, medicineId };
  const before = await db.collection("stockrecords").findOne(sourceFilter);
  if (!before) throw new BusinessError("The selected source medicine has no stock record.");
  const marker = new Error("Intentional rollback test failure.");
  try {
    await runAtomic(async (session) => {
      await takeStock(session, sourceId, medicineId, quantity);
      throw marker;
    });
  } catch (error) {
    if (error !== marker) throw error;
  }
  const after = await db.collection("stockrecords").findOne(sourceFilter);
  if (!after || after.quantity !== before.quantity) {
    throw new Error("Rollback verification failed: stock quantity changed.");
  }
  return { rolledBack: true, quantity: after.quantity };
}

/** Create a stock record and log its initial quantity as a receipt. */
async function createStock(input) {
  const centreId = integer(input.centreId, "Health centre", { minimum: 0 });
  const medicineId = integer(input.medicineId, "Medicine", { minimum: 0 });
  const quantity = integer(input.quantity, "Quantity", { minimum: 0 });
  const expiry = dateValue(input.expiry, "Expiry date");
  await runAtomic(async (session) => {
    await requireDocument("healthcentres", centreId, "Health centre", session);
    await requireDocument("medicines", medicineId, "Medicine", session);
    await putStock(session, centreId, medicineId, quantity, expiry);
    await logMovement(session, "RECEIVE", medicineId, quantity, {
      centreId,
      note: "Initial stock record",
    });
  });
}

/** Update stock quantities and expiry dates and log quantity adjustments. */
async function updateStock(centreId, medicineId, input) {
  const quantity = integer(input.quantity, "Quantity", { minimum: 0 });
  const expiry = dateValue(input.expiry, "Expiry date");
  await runAtomic(async (session) => {
    const filter = { centreId, medicineId };
    const record = await db.collection("stockrecords").findOne(filter, sessionOptions(session));
    if (!record) throw new BusinessError("Stock record not found.");
    const result = await db.collection("stockrecords").updateOne(
      filter,
      { $set: { quantity, expiry, recorded: now() } },
      sessionOptions(session),
    );
    if (!result.matchedCount) throw new BusinessError("Stock record no longer exists.");
    if (record.quantity !== quantity) {
      await logMovement(session, "ADJUST", medicineId, Math.abs(quantity - record.quantity), {
        centreId,
        note: `Manual adjustment ${record.quantity} -> ${quantity}`,
      });
    }
  });
}

/** Preserve a record snapshot before removing it from active application data. */
async function deleteEntity(name, id, actor) {
  const collection = entityCollection(name);
  await runAtomic(async (session) => {
    const record = await findRequired(name, id, name.slice(0, -1), session);
    if (name === "healthcentres") {
      const stock = await db.collection("stockrecords").find({ centreId: id }, sessionOptions(session)).toArray();
      for (const row of stock) await archiveAndDelete("stockrecords", row, actor, session);
      const expiredStock = await db.collection("expired_stock")
        .find({ centreId: id }, sessionOptions(session)).toArray();
      for (const row of expiredStock) await archiveAndDelete("expired_stock", row, actor, session);
      const patients = await db.collection("patients")
        .find({ healthCentreId: id }, sessionOptions(session)).toArray();
      for (const patient of patients) {
        const visits = await db.collection("patient_visits")
          .find({ patientId: patient._id }, sessionOptions(session)).toArray();
        for (const visit of visits) await archiveAndDelete("patient_visits", visit, actor, session);
        await archiveAndDelete("patients", patient, actor, session);
      }
      await db.collection("users").updateMany(
        { healthCentreId: id, active: true },
        { $set: { active: false, disabledByCentreArchiveAt: now() } },
        sessionOptions(session),
      );
    } else if (name === "medicines") {
      const stock = await db.collection("stockrecords").find({ medicineId: id }, sessionOptions(session)).toArray();
      for (const row of stock) await archiveAndDelete("stockrecords", row, actor, session);
      const expiredStock = await db.collection("expired_stock")
        .find({ medicineId: id }, sessionOptions(session)).toArray();
      for (const row of expiredStock) await archiveAndDelete("expired_stock", row, actor, session);
    }
    await archiveAndDelete(name, record, actor, session);
    await writeAuditLog(actor, "archive", name, id, { cascade: name === "healthcentres" || name === "medicines" }, session);
  });
}

async function ensureRestorableRecord(resource, record, database) {
  const collection = database.collection(resource);
  if (await collection.findOne({ _id: record._id })) {
    throw new BusinessError("Cannot restore this item because its original ID is already in use.", 409);
  }
  if (["healthcentres", "medicines", "suppliers"].includes(resource)
    && await collection.findOne({ name: record.name })) {
    throw new BusinessError("Cannot restore this item because its original name is already in use.", 409);
  }
  if (resource === "stockrecords"
    && await collection.findOne({ centreId: record.centreId, medicineId: record.medicineId })) {
    throw new BusinessError("A stock record for this centre and medicine already exists.", 409);
  }
}

async function restoreRequiredRecord(resource, recordId, label, actor, database, restoring) {
  if (await database.collection(resource).findOne({ _id: recordId })) return;
  const dependency = await database.collection("record_archive").findOne({
    resource,
    recordId,
    restoredAt: { $exists: false },
  }, { sort: { deletedAt: 1 } });
  if (!dependency) {
    throw new BusinessError(`Cannot restore this item because its required ${label} is unavailable.`, 409);
  }
  await restoreArchivedRecord(dependency._id, actor, database, restoring);
}

async function restoreArchivedRecord(archiveId, actor, database = db, restoring = new Set()) {
  const archiveKey = String(archiveId);
  if (restoring.has(archiveKey)) {
    throw new BusinessError("A circular restore dependency was detected.", 409);
  }
  const archived = await database.collection("record_archive").findOne({ _id: archiveId });
  if (!archived) throw new BusinessError("Archived record not found.", 404);
  if (archived.restoredAt) throw new BusinessError("This record has already been restored.", 409);

  const { resource, record } = archived;
  const allowedResources = new Set([...Object.keys(ID_BASE), "patient_visits", "stockrecords", "expired_stock"]);
  if (!allowedResources.has(resource)) {
    throw new BusinessError("This archived record type cannot be restored.", 400);
  }
  restoring.add(archiveKey);
  try {
    await ensureRestorableRecord(resource, record, database);
    if (resource === "stockrecords" || resource === "expired_stock") {
      await restoreRequiredRecord("healthcentres", record.centreId, "health centre", actor, database, restoring);
      await restoreRequiredRecord("medicines", record.medicineId, "medicine", actor, database, restoring);
    } else if (resource === "patient_visits") {
      await restoreRequiredRecord("patients", record.patientId, "patient", actor, database, restoring);
    } else if (resource === "patients") {
      await restoreRequiredRecord("healthcentres", record.healthCentreId, "health centre", actor, database, restoring);
    }

    await database.collection(resource).insertOne(record);
    const restoredAt = now();
    const result = await database.collection("record_archive").updateOne(
      { _id: archiveId, restoredAt: { $exists: false } },
      {
        $set: {
          restoredAt,
          restoredById: String(actor._id),
          restoredByName: actor.name,
        },
      },
    );
    if (!result.modifiedCount) {
      await database.collection(resource).deleteOne({ _id: record._id });
      throw new BusinessError("This record was restored in another session.", 409);
    }
    if (resource === "healthcentres") {
      await database.collection("users").updateMany(
        { healthCentreId: record._id, disabledByCentreArchiveAt: { $exists: true } },
        { $set: { active: true }, $unset: { disabledByCentreArchiveAt: "" } },
      );
    }
    await writeAuditLog(actor, "restore", resource, record._id, { archiveId }, undefined, database);
    return { resource, recordId: record._id };
  } finally {
    restoring.delete(archiveKey);
  }
}

/** Route the supported JSON API requests to database operations. */
async function routeApi(request, response, url, user) {
  const method = request.method;
  const parts = url.pathname.split("/").filter(Boolean).slice(1);
  const body = ["POST", "PUT", "PATCH", "DELETE"].includes(method)
    ? await readJson(request)
    : {};

  if (parts[0] === "auth") return routeAuth(request, response, parts, body);
  if (method === "GET" && parts.length === 1 && parts[0] === "health") {
    return sendJson(response, 200, { connected: true, database: DB_NAME, transactionsSupported });
  }
  if (!user) throw new BusinessError("Sign in to continue.", 401);
  if (parts[0] === "expired-stock") {
    requireManagerAccess(user);
    if (method === "GET" && parts.length === 1) {
      return sendJson(response, 200, await listQuarantinedStock(user));
    }
    throw new BusinessError("The requested expired-stock route does not exist.", 404);
  }
  if (parts[0] === "archive") {
    requireSystemAdmin(user);
    if (method === "GET" && parts.length === 1) {
      const filter = {};
      const resource = url.searchParams.get("resource");
      if (resource) filter.resource = resource;
      if (url.searchParams.get("includeRestored") !== "true") {
        filter.restoredAt = { $exists: false };
      }
      const records = await db.collection("record_archive")
        .find(filter)
        .sort({ deletedAt: -1 })
        .limit(500)
        .toArray();
      return sendJson(response, 200, records.map((entry) => {
        const record = { ...entry.record };
        delete record.passwordHash;
        return { ...entry, record };
      }));
    }
    if (method === "POST" && parts.length === 3 && parts[2] === "restore") {
      const restored = await restoreArchivedRecord(parts[1], user);
      return sendJson(response, 200, { ok: true, ...restored });
    }
    throw new BusinessError("The requested archive route does not exist.", 404);
  }
  if (parts[0] === "audit") {
    requireSystemAdmin(user);
    if (method === "GET" && parts.length === 1) {
      const logs = await db.collection("audit_logs")
        .find({})
        .sort({ at: -1 })
        .limit(500)
        .toArray();
      return sendJson(response, 200, logs);
    }
    throw new BusinessError("The requested audit route does not exist.", 404);
  }
  if (parts[0] === "requests") {
    requireManagerAccess(user);
    const collection = db.collection("requests");
    if (method === "GET" && parts.length === 1) {
      return sendJson(response, 200, await collection.find(requestsVisibleTo(user))
        .sort({ updatedAt: -1 })
        .limit(500)
        .toArray());
    }
    if (method === "POST" && parts.length === 1) {
      const requestType = choice(body.requestType, ["supplier", "transfer"], "Request type");
      const medicineId = integer(body.medicineId, "Medicine", { minimum: 0 });
      const medicine = await findRequired("medicines", medicineId, "Medicine");
      let recipientName;
      let supplier = null;
      let sourceCentre = null;
      let destinationCentre = null;
      if (requestType === "supplier") {
        const supplierId = integer(body.supplierId, "Supplier", { minimum: 0 });
        const centreId = integer(body.centreId, "Health centre", { minimum: 0 });
        requireCentreAccess(user, centreId);
        supplier = await findRequired("suppliers", supplierId, "Supplier");
        if (!supplier.supplies.includes(medicineId)) {
          throw new BusinessError(`${supplier.name} does not supply the selected medicine.`);
        }
        await requireDocument("healthcentres", centreId, "Health centre");
        recipientName = supplier.name;
      } else {
        const sourceCentreId = integer(body.sourceCentreId, "Source health centre", { minimum: 0 });
        const destinationCentreId = integer(body.destinationCentreId, "Destination health centre", { minimum: 0 });
        if (sourceCentreId === destinationCentreId) {
          throw new BusinessError("Source and destination health centres must be different.");
        }
        requireCentreAccess(user, sourceCentreId);
        sourceCentre = await findRequired("healthcentres", sourceCentreId, "Source health centre");
        destinationCentre = await findRequired("healthcentres", destinationCentreId, "Destination health centre");
        const destinationManager = await db.collection("users").findOne({
          role: "manager",
          healthCentreId: destinationCentreId,
          active: true,
        }, { projection: { _id: 1 } });
        if (!destinationManager) {
          throw new BusinessError("No active manager is assigned to the destination centre. Assign a manager in Staff accounts first.");
        }
        recipientName = destinationCentre.name;
      }

      const requestRecord = buildRequest(body, user, recipientName);
      await collection.insertOne(requestRecord);
      if (requestType === "transfer") {
        return sendJson(response, 201, {
          request: requestRecord,
          message: "Transfer request sent to the destination centre's manager inbox in MedTrack.",
        });
      }
      const subject = `Medicine order request: ${medicine.name}`;
      const details = `Supplier: ${supplier.name}\nDeliver to: ${recipientName}\nMedicine: ${medicine.name}\nQuantity: ${requestRecord.quantity} ${medicine.unit}`;
      const mailto = mailtoUrl(
        requestRecord.recipientEmail,
        subject,
        `Hello ${recipientName},\n\n${user.name} has submitted a medicine supplier request.\n${details}\n\nPlease reply with your decision. The request is recorded in MedTrack as pending.`,
      );
      return sendJson(response, 201, {
        request: requestRecord,
        mailtoUrl: mailto,
        message: "Request saved as pending. Open the email draft, review it, and send it.",
      });
    }
    if (method === "PATCH" && parts.length === 2) {
      const current = await collection.findOne({ _id: parts[1] });
      if (!current) throw new BusinessError("Request not found.", 404);
      const status = choice(body.status, Object.keys(REQUEST_STATUS_TRANSITIONS), "Status");
      const allowedStatuses = REQUEST_STATUS_TRANSITIONS[current.status] || [];
      if (!allowedStatuses.includes(status)) {
        throw new BusinessError(`A ${current.status.replace("_", " ")} request cannot move to ${status.replace("_", " ")}.`);
      }
      if (!canUpdateRequestStatus(user, current, status)) {
        throw new BusinessError(
          current.requestType === "transfer"
            ? "Only the destination manager can respond to a transfer request; the requesting centre can complete or cancel it."
            : "You cannot update a supplier request for another health centre.",
          403,
        );
      }
      let note = "";
      if (body.note != null && body.note !== "") {
        note = text(body.note, "Progress note");
        if (note.length > 500) throw new BusinessError("Progress note cannot exceed 500 characters.");
      }
      const at = now();
      const changed = await collection.updateOne(
        { _id: current._id, status: current.status },
        {
          $set: { status, updatedAt: at },
          $push: {
            history: {
              status,
              at,
              by: String(user._id),
              byName: user.name,
              note,
            },
          },
        },
      );
      if (!changed.modifiedCount) {
        throw new BusinessError("This request changed in another session. Refresh and try again.", 409);
      }
      const updated = await collection.findOne({ _id: current._id });
      return sendJson(response, 200, { request: updated });
    }
    throw new BusinessError("The requested request route does not exist.", 404);
  }
  if (parts[0] === "staff") {
    requireManagerAccess(user);
    if (method === "GET" && parts.length === 1) {
      const filter = isSystemAdmin(user)
        ? {}
        : { healthCentreId: user.healthCentreId, role: { $in: ["manager", "receptionist", "doctor"] } };
      const staff = await db.collection("users").find(
        filter,
        { projection: { passwordHash: 0 } },
      ).sort({ createdAt: -1 }).toArray();
      return sendJson(response, 200, staff.map(publicUser).map((account, index) => ({
        ...account,
        active: staff[index].active,
        createdAt: staff[index].createdAt,
      })));
    }
    if (method === "POST" && parts.length === 3 && parts[2] === "reset-password") {
      if (!ObjectId.isValid(parts[1])) throw new BusinessError("Staff account not found.", 404);
      const account = await db.collection("users").findOne({
        _id: new ObjectId(parts[1]),
        active: true,
      });
      if (!account) throw new BusinessError("Active staff account not found.", 404);
      if (String(account._id) === String(user._id)) {
        throw new BusinessError("A system administrator cannot reset their own account.");
      }
      if (!isSystemAdmin(user)
        && (account.healthCentreId !== user.healthCentreId || !["receptionist", "doctor"].includes(account.role))) {
        throw new BusinessError("You can only manage staff assigned to your health centre.", 403);
      }
      const systemAdmin = await db.collection("users").findOne({ role: "system_admin", active: true });
      if (!systemAdmin) throw new BusinessError("No active system administrator can receive the reset link.", 503);
      const mailtoUrl = await requestPasswordReset(account, systemAdmin);
      await writeAuditLog(user, "password_reset_requested", "users", String(account._id));
      return sendJson(response, 202, {
        ok: true,
        mailtoUrl,
        message: "Open the email draft addressed to the system administrator, review it, and send the reset link.",
      });
    }
    if (method === "PATCH" && parts.length === 2) {
      if (!ObjectId.isValid(parts[1])) throw new BusinessError("Staff account not found.", 404);
      const account = await db.collection("users").findOne({ _id: new ObjectId(parts[1]) });
      if (!account) throw new BusinessError("Staff account not found.", 404);
      if (String(account._id) === String(user._id)) {
        throw new BusinessError("You cannot change or disable your own account here.");
      }
      if (Object.hasOwn(body, "healthCentreId")) {
        requireSystemAdmin(user);
        if (account.role !== "manager") throw new BusinessError("Only centre manager accounts can be reassigned.");
        const healthCentreId = integer(body.healthCentreId, "Health centre", { minimum: 0 });
        await requireDocument("healthcentres", healthCentreId, "Health centre");
        await db.collection("users").updateOne(
          { _id: account._id },
          { $set: { healthCentreId } },
        );
        await writeAuditLog(user, "centre_assignment_changed", "users", String(account._id), { healthCentreId });
        return sendJson(response, 200, { ok: true });
      }
      if (typeof body.active !== "boolean") {
        throw new BusinessError("Active must be true or false.");
      }
      if (!isSystemAdmin(user)
        && (account.healthCentreId !== user.healthCentreId || !["receptionist", "doctor"].includes(account.role))) {
        throw new BusinessError("You can only manage staff assigned to your health centre.", 403);
      }
      await db.collection("users").updateOne({ _id: account._id }, { $set: { active: body.active } });
      if (!body.active) await db.collection("sessions").deleteMany({ userId: account._id });
      await writeAuditLog(user, body.active ? "staff_enabled" : "staff_disabled", "users", String(account._id));
      return sendJson(response, 200, { ok: true });
    }
    throw new BusinessError("The requested staff route does not exist.", 404);
  }
  if (parts[0] === "patients") {
    if (method === "GET" && parts.length === 1) {
      const search = (url.searchParams.get("search") || "").trim();
      const filter = isSystemAdmin(user)
        ? {}
        : { healthCentreId: user.healthCentreId };
      if (search) filter.name = escapedRegex(search);
      const patients = await db.collection("patients")
        .find(filter)
        .sort({ createdAt: -1 })
        .limit(500)
        .toArray();
      return sendJson(response, 200, patients);
    }
    if (method === "POST" && parts.length === 1) {
      requireRole(user, ["receptionist", "doctor"]);
      await requireDocument("healthcentres", user.healthCentreId, "Health centre");
      const patient = buildPatient(body, user.healthCentreId);
      patient._id = await nextId("patients");
      await db.collection("patients").insertOne(patient);
      return sendJson(response, 201, { ok: true, id: patient._id });
    }
    if (parts.length === 2) {
      const patientId = integer(parts[1], "Patient ID", { minimum: 0 });
      if (method === "GET") {
        return sendJson(response, 200, await patientDetails(user, patientId));
      }
      if (method === "DELETE") {
        requireManagerAccess(user);
        const patient = await patientById(user, patientId);
        await runAtomic(async (session) => {
          const visits = await db.collection("patient_visits")
            .find({ patientId }, sessionOptions(session)).toArray();
          for (const visit of visits) {
            await archiveAndDelete("patient_visits", visit, user, session);
          }
          await archiveAndDelete("patients", patient, user, session);
          await writeAuditLog(user, "archive", "patients", patientId, {
            archivedVisits: visits.length,
          }, session);
        });
        return sendJson(response, 200, { ok: true });
      }
    }
    if (parts.length === 3 && parts[2] === "visits" && method === "POST") {
      const visit = await addPatientVisit(user, parts[1], body);
      return sendJson(response, 201, { ok: true, visit });
    }
    throw new BusinessError("The requested patient route does not exist.", 404);
  }
  if (method === "GET" && parts.length === 1 && parts[0] === "dashboard") {
    return sendJson(response, 200, await dashboardData(user));
  }
  if (method === "GET" && parts[0] === "reports" && parts[1] === "nearest") {
    requireManagerAccess(user);
    const medicineId = integer(url.searchParams.get("medicineId"), "Medicine", { minimum: 0 });
    const longitude = coordinate(url.searchParams.get("longitude"), "Longitude", -180, 180);
    const latitude = coordinate(url.searchParams.get("latitude"), "Latitude", -90, 90);
    const result = await db.collection("healthcentres").aggregate([
      {
        $geoNear: {
          near: { type: "Point", coordinates: [longitude, latitude] },
          distanceField: "distanceMeters",
          spherical: true,
          ...(!isSystemAdmin(user) ? { query: { _id: user.healthCentreId } } : {}),
        },
      },
      {
        $lookup: {
          from: "stockrecords",
          let: { centreId: "$_id" },
          pipeline: [{
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$centreId", "$$centreId"] },
                  { $eq: ["$medicineId", medicineId] },
                  { $gt: ["$quantity", 0] },
                ],
              },
            },
          }],
          as: "availableStock",
        },
      },
      { $match: { "availableStock.0": { $exists: true } } },
      { $unwind: "$availableStock" },
      {
        $project: {
          _id: 1,
          name: 1,
          district: 1,
          distanceKm: { $divide: ["$distanceMeters", 1000] },
          quantity: "$availableStock.quantity",
        },
      },
    ]).toArray();
    return sendJson(response, 200, result);
  }
  if (method === "GET" && parts[0] === "movements") {
    const filter = isSystemAdmin(user) ? {} : { centreId: user.healthCentreId };
    const movements = await db.collection("stock_movements")
      .find(filter)
      .sort({ at: -1 })
      .limit(100)
      .toArray();
    return sendJson(response, 200, movements);
  }
  if (method === "POST" && parts[0] === "actions") {
    if (parts[1] === "dispense") {
      requireRole(user, ["doctor"]);
      await addPatientVisit(user, body.patientId, body);
    }
    else if (parts[1] === "receive") {
      requireManagerAccess(user);
      requireCentreAccess(user, integer(body.centreId, "Health centre", { minimum: 0 }));
      await receiveDelivery(body);
    }
    else if (parts[1] === "transfer") {
      requireManagerAccess(user);
      requireCentreAccess(user, integer(body.sourceId, "Source health centre", { minimum: 0 }));
      await transferStock(body);
    }
    else if (parts[1] === "rollback-demo") {
      requireManagerAccess(user);
      requireCentreAccess(user, integer(body.sourceId, "Source health centre", { minimum: 0 }));
      return sendJson(response, 200, await demonstrateRollback(body));
    }
    else throw new BusinessError("Unknown stock operation.");
    return sendJson(response, 200, { ok: true });
  }
  if (method === "POST" && parts[0] === "seed") {
    requireSystemAdmin(user);
    await seedDatabase();
    return sendJson(response, 200, { ok: true });
  }
  if (method === "DELETE" && parts[0] === "reset") {
    requireSystemAdmin(user);
    const preserve = new Set([
      "users",
      "sessions",
      "auth_tokens",
      "auth_setup",
      "record_archive",
      "audit_logs",
      "counters",
    ]);
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    for (const collection of collections) {
      if (preserve.has(collection.name)) continue;
      const documents = await db.collection(collection.name).find({}).toArray();
      for (const record of documents) {
        await db.collection("record_archive").insertOne(
          archiveMetadata(collection.name, record, user),
        );
      }
      await db.collection(collection.name).drop();
    }
    await setupDatabase();
    await writeAuditLog(user, "database_reset", "database", undefined, {
      archivedCollections: collections.filter((collection) => !preserve.has(collection.name)).map((item) => item.name),
    });
    return sendJson(response, 200, { ok: true });
  }

  const collectionName = parts[0];
  if (collectionName === "stockrecords") {
    const collection = db.collection(collectionName);
    if (method === "GET" && parts.length === 1) {
      const filter = url.searchParams.get("filter") || "all";
      const search = (url.searchParams.get("search") || "").trim();
      return sendJson(response, 200, await listStockRecords(user, filter, search));
    }
    if (method === "POST" && parts.length === 1) {
      requireManagerAccess(user);
      requireCentreAccess(user, integer(body.centreId, "Health centre", { minimum: 0 }));
      await createStock(body);
      return sendJson(response, 201, { ok: true });
    }
    if (parts.length === 2) {
      const [centreIdText, medicineIdText] = parts[1].split(":");
      const centreId = integer(centreIdText, "Health centre", { minimum: 0 });
      const medicineId = integer(medicineIdText, "Medicine", { minimum: 0 });
      if (method !== "GET") {
        requireManagerAccess(user);
        requireCentreAccess(user, centreId);
      }
      if (method === "GET") {
        requireCentreAccess(user, centreId);
        const record = await collection.aggregate(stockPipeline({ centreId, medicineId })).next();
        if (!record) throw new BusinessError("Stock record not found.", 404);
        return sendJson(response, 200, decorateStock([record])[0]);
      }
      if (method === "PATCH") await updateStock(centreId, medicineId, body);
      else if (method === "DELETE") {
        const record = await collection.findOne({ centreId, medicineId });
        if (!record) throw new BusinessError("Stock record not found.");
        await archiveAndDelete("stockrecords", record, user);
        await writeAuditLog(user, "archive", "stockrecords", String(record._id), { centreId, medicineId });
      } else if (kind === "rollback-demo") {
        title = "Test transaction rollback"; route = "actions/rollback-demo";
        definitions = [
          {key:"sourceId",label:"Source centre",type:"select",options:data.centres.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"quantity",label:"Quantity to temporarily remove",type:"number"}
        ];
      } else {
        throw new BusinessError("Unsupported stock-record operation.");
      }
      return sendJson(response, 200, { ok: true });
    }
  }

  if (Object.hasOwn(ID_BASE, collectionName)) {
    if (collectionName === "suppliers") requireManagerAccess(user);
    const collection = entityCollection(collectionName);
    if (method === "GET" && parts.length === 1) {
      const search = (url.searchParams.get("search") || "").trim();
      const filter = search ? { name: escapedRegex(search) } : {};
      if (collectionName === "healthcentres" && !isSystemAdmin(user)) {
        filter._id = user.healthCentreId;
      }
      return sendJson(response, 200, await collection.find(filter).sort({ _id: 1 }).toArray());
    }
    if (parts.length === 2) {
      const id = integer(parts[1], "Record ID", { minimum: 0 });
      if (method === "GET") {
        const document = await collection.findOne({ _id: id });
        if (!document) throw new BusinessError("Record not found.");
        if (collectionName === "healthcentres") requireCentreAccess(user, id);
        return sendJson(response, 200, document);
      }
      if (method === "PATCH") {
        requireSystemAdmin(user);
        const current = await collection.findOne({ _id: id });
        if (!current) throw new BusinessError("Record not found.");
        const builders = {
          healthcentres: buildHealthCentre,
          medicines: buildMedicine,
          suppliers: buildSupplier,
        };
        const updated = builders[collectionName](body);
        if (collectionName === "suppliers") {
          const missing = await collectionNameForMedicineIds(updated.supplies);
          if (missing.length) {
            throw new BusinessError(`Unknown medicine ID(s): ${missing.join(", ")}.`);
          }
        }
        await collection.updateOne({ _id: id }, { $set: updated });
        await writeAuditLog(user, "update", collectionName, id);
        return sendJson(response, 200, { ok: true });
      }
      if (method === "DELETE") {
        requireSystemAdmin(user);
        await deleteEntity(collectionName, id, user);
        return sendJson(response, 200, { ok: true });
      }
    }
    if (method === "POST" && parts.length === 1) {
      requireSystemAdmin(user);
      const builders = {
        healthcentres: buildHealthCentre,
        medicines: buildMedicine,
        suppliers: buildSupplier,
      };
      const document = builders[collectionName](body);
      if (collectionName === "suppliers") {
        const missing = await collectionNameForMedicineIds(document.supplies);
        if (missing.length) {
          throw new BusinessError(`Unknown medicine ID(s): ${missing.join(", ")}.`);
        }
      }
      document._id = await nextId(collectionName);
      await collection.insertOne(document);
      await writeAuditLog(user, "create", collectionName, document._id);
      return sendJson(response, 201, { ok: true, id: document._id });
    }
  }
  throw new BusinessError("The requested API route does not exist.");
}

/** Return medicine IDs that are not present in the medicine catalogue. */
async function collectionNameForMedicineIds(ids) {
  if (!ids.length) return [];
  const found = await db.collection("medicines")
    .find({ _id: { $in: ids } }, { projection: { _id: 1 } })
    .toArray();
  const valid = new Set(found.map((medicine) => medicine._id));
  return ids.filter((id) => !valid.has(id));
}

/** Serve the app shell or dispatch a same-origin JSON API request. */
async function handleRequest(request, response) {
  try {
    const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname === "/" && request.method === "GET") {
      return sendApp(response);
    }
    if (url.pathname && request.method === "GET" && IMAGE_ASSETS.has(url.pathname)) {
      const image = await fs.promises.readFile(
        path.join(__dirname, "assets", IMAGE_ASSETS.get(url.pathname)),
      );
      response.writeHead(200, {
        "content-type": "image/jpeg",
        "content-length": image.length,
        "cache-control": "public, max-age=86400",
        "x-content-type-options": "nosniff",
      });
      return response.end(image);
    }
    if (url.pathname.startsWith("/api/")) {
      const user = await currentUser(request);
      return await routeApi(request, response, url, user);
    }
    return sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    const normalized = normalizeError(error);
    if (normalized.status >= 500) {
      console.error("Request failed:", error);
    }
    if (!response.headersSent) {
      sendJson(response, normalized.status, { error: normalized.message });
    } else {
      response.destroy(error);
    }
  }
}

/** Start the HTTP server after MongoDB schema and index setup succeeds. */
async function start() {
  try {
    await connectDatabase();
  } catch (error) {
    console.error(`Could not connect to MongoDB at ${MONGO_URI}:`, error.message);
    process.exitCode = 1;
    return;
  }

  const server = http.createServer(handleRequest);
  server.on("error", (error) => {
    console.error("HTTP server error:", error);
    process.exitCode = 1;
  });
  server.listen(PORT, HOST, () => {
    console.log(`Medicine Tracking System listening on ${HOST}:${PORT}`);
    console.log(`Application URL: ${PUBLIC_BASE_URL}`);
    console.log(`MongoDB database: ${DB_NAME}`);
    console.log(
      transactionsSupported
        ? "MongoDB replica set detected; multi-document transactions are enabled."
        : "Standalone MongoDB detected; multi-document rollback is unavailable.",
    );
  });

  const shutdown = async () => {
    server.close();
    if (client) await client.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

const APP_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MedTrack · Medicine Operations</title>
  <style>
    :root{font-family:Inter,"Segoe UI",Arial,sans-serif;color:#172b45;background:#f4f7fb;font-synthesis:none}
    *{box-sizing:border-box}body{margin:0;min-width:360px}.shell{min-height:100vh;display:flex}
    .sidebar{width:242px;background:#14243a;color:white;padding:25px 13px;display:flex;flex-direction:column;flex-shrink:0}
    .brand{display:flex;align-items:center;gap:12px;padding:2px 12px 32px}.brand-icon{font-size:29px;color:#12b8a6}
    .brand strong{display:block;font-size:14px;letter-spacing:1px}.brand small{font-size:8px;color:#91a5ba;letter-spacing:1px}
    .nav-title{padding:0 12px 9px;color:#72869d;font-size:9px;font-weight:800;letter-spacing:1px}
    .nav{border:0;background:transparent;color:#bac6d4;text-align:left;width:100%;padding:12px 14px;border-radius:9px;margin:2px 0;font-size:13px;cursor:pointer}
    .nav:hover,.nav.active{background:#203750;color:white}.nav.active{box-shadow:inset 3px 0 #12b8a6}
    .side-bottom{margin-top:auto;border-top:1px solid #34465b;padding:15px 11px 0;color:#d2dce7;font-size:10px}
    .side-bottom small{display:block;color:#8fa3b9;font-size:9px;font-weight:800;margin-bottom:7px}
    main{min-width:0;flex:1;display:flex;flex-direction:column}.topbar{height:74px;background:white;display:flex;align-items:center;justify-content:space-between;padding:0 30px}
    h1{font-size:19px;margin:0;color:#172b45}.clock{font-size:12px;color:#78869a}.status-pill{background:#e8f7f3;color:#187f6a;padding:9px 13px;border-radius:20px;font-size:11px;font-weight:700}
    .content{padding:25px 30px;flex:1;overflow:auto}.footer{padding:10px 30px 15px;color:#78869a;font-size:11px;display:flex;justify-content:space-between}
    .page{display:none}.page.active{display:block}.page-intro{margin-bottom:20px}.page-intro h2{margin:0;font-size:24px}.page-intro p{margin:6px 0 0;color:#78869a;font-size:13px}
    .toolbar{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-bottom:15px}.toolbar .spacer{flex:1}
    button,.button{border:0;border-radius:8px;background:#fff;color:#354b64;padding:10px 13px;font-size:12px;font-weight:650;cursor:pointer;box-shadow:0 1px 3px #16283a12}
    button:hover{filter:brightness(.97)}button.primary{background:#12a998;color:#fff}button.danger{color:#bd4d59}
    input,select{border:1px solid #dfe6ef;border-radius:8px;background:white;padding:10px 11px;color:#172b45;font:inherit;font-size:12px}
    input:focus,select:focus{outline:2px solid #12b8a633;border-color:#12b8a6}
    .cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:13px;margin:16px 0}
    .card,.panel{background:#fff;border:1px solid #e6ebf2;border-radius:12px;padding:17px}
    .metric-icon{width:37px;height:34px;border-radius:9px;display:grid;place-items:center;color:#fff;font-size:17px;font-weight:800}
    .metric-title{font-size:9px;letter-spacing:.8px;color:#78869a;font-weight:800;margin-top:13px}
    .metric-value{font-size:27px;font-weight:800;margin-top:3px}.metric-detail{font-size:10px;color:#78869a;margin-top:5px}
    .dashboard-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(330px,1fr);gap:14px}
    .panel h3{margin:0;font-size:14px}.sub{color:#8491a2;font-size:11px;margin:5px 0 15px}
    .graph-scroll{overflow:auto;max-height:400px}.chart-row{display:grid;grid-template-columns:minmax(105px,155px) minmax(90px,1fr) 65px;align-items:center;gap:10px;margin:9px 0;font-size:11px}
    .chart-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#52647a}.chart-track{height:12px;background:#eef2f7;border-radius:20px;overflow:hidden}
    .chart-bar{height:100%;border-radius:20px;min-width:2px}.chart-value{text-align:right;font-weight:700}
    .table-wrap{overflow:auto;background:white;border:1px solid #e6ebf2;border-radius:11px}
    table{width:100%;border-collapse:collapse;white-space:nowrap;font-size:11px}thead{background:#f2f5f9;color:#64758a}
    th{text-align:left;padding:12px 13px;font-size:9px;letter-spacing:.5px}td{padding:11px 13px;border-top:1px solid #edf1f5}
    tr:hover td{background:#f8fafc}.badge{display:inline-block;border-radius:20px;padding:4px 8px;font-size:9px;font-weight:800;background:#eef2f7;color:#627187}
    .badge.low,.badge.expired{background:#fff0ef;color:#bc4c55}.badge.expiring{background:#fff5df;color:#9a6b1f}
    .row-actions{display:flex;gap:5px}.row-actions button{padding:6px 8px;font-size:10px}
    .empty{text-align:center;color:#8996a7;padding:26px}.alert-line{display:flex;gap:8px;align-items:center;padding:9px 0;border-top:1px solid #edf1f5;font-size:11px}
    .operation-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
    .operation{display:flex;align-items:center;gap:14px}.operation-icon{width:44px;height:44px;border-radius:11px;color:white;display:grid;place-items:center;font-size:20px;font-weight:800}
    .operation h3{margin:0 0 5px;font-size:14px}.operation p{margin:0;color:#78869a;font-size:11px;line-height:1.5}.operation button{margin-left:auto;white-space:nowrap}
    .notice{padding:12px 14px;border-radius:9px;background:#fff5df;color:#87631e;font-size:11px;margin-top:14px}
    .reports-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
    .report-card{display:flex;gap:12px;align-items:center}.report-stripe{width:5px;align-self:stretch;border-radius:5px}
    .report-card .copy{flex:1}.report-card h3{margin:0 0 5px;font-size:13px}.report-card p{margin:0;color:#78869a;font-size:11px}
    dialog{border:0;border-radius:14px;padding:0;width:min(520px,calc(100% - 30px));box-shadow:0 20px 70px #14243a44}
    dialog::backdrop{background:#14243a88}.dialog-head{padding:18px 20px;border-bottom:1px solid #e9edf3;display:flex;justify-content:space-between;align-items:center}
    .dialog-head h2{margin:0;font-size:17px}.dialog-body{padding:18px 20px;max-height:65vh;overflow:auto}
    .field{display:grid;gap:6px;margin-bottom:13px}.field label{font-size:11px;color:#53657a;font-weight:700}
    .field input,.field select{width:100%}.field select[multiple]{height:125px}.dialog-actions{display:flex;justify-content:flex-end;gap:8px;padding:13px 20px;border-top:1px solid #e9edf3}
    .toast{position:fixed;right:24px;bottom:24px;background:#172b45;color:white;padding:13px 17px;border-radius:10px;font-size:12px;box-shadow:0 8px 30px #15243b44;z-index:5;max-width:min(440px,calc(100% - 30px))}
    .toast.error{background:#ad3d49}.hidden{display:none!important}.loading{opacity:.6;pointer-events:none}
    .auth-screen{min-height:100vh;display:grid;place-items:center;padding:24px;background:linear-gradient(145deg,#14243a,#203d55)}
    .auth-card{width:min(440px,100%);background:#fff;border-radius:16px;padding:30px;box-shadow:0 20px 70px #08162666}
    .auth-card h1{font-size:23px;margin-bottom:8px}.auth-card p{color:#78869a;font-size:13px;line-height:1.55}
    .auth-card form{margin-top:22px}.auth-card .field input{font-size:14px;padding:12px}
    .auth-card .primary{width:100%;margin-top:8px}.auth-links{display:flex;justify-content:space-between;margin-top:16px}
    .auth-links button{color:#188d81;padding:5px 0;box-shadow:none;background:transparent}
    .account-tools{display:flex;align-items:center;gap:8px}.account-tools button{padding:7px 9px}
    .patient-tabs{display:flex;gap:7px;margin-bottom:14px;border-bottom:1px solid #e8edf3}
    .patient-tabs button{border-radius:8px 8px 0 0;background:#f3f6f9;box-shadow:none}
    .patient-tabs button.active{background:#e2f5f1;color:#147d72}
    .detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
    .detail-item{padding:11px;background:#f6f8fb;border-radius:8px;font-size:12px;overflow-wrap:anywhere}
    .detail-item strong{display:block;color:#78869a;font-size:9px;text-transform:uppercase;margin-bottom:5px}
    .care-gallery{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:0 0 18px}
    .care-photo{position:relative;min-width:0;height:150px;margin:0;overflow:hidden;border-radius:12px;background:#dfe8ef;isolation:isolate}
    .care-photo img{display:block;width:100%;height:100%;object-fit:cover;transition:transform .35s ease}
    .care-photo:hover img{transform:scale(1.035)}
    .care-photo:after{content:"";position:absolute;inset:30% 0 0;background:linear-gradient(transparent,rgba(13,28,44,.78));pointer-events:none}
    .care-photo figcaption{position:absolute;left:15px;right:12px;bottom:13px;display:grid;gap:3px;color:white;text-shadow:0 1px 3px #0008}
    .care-photo figcaption strong{font-size:13px}.care-photo figcaption span{font-size:10px;color:#e3edf6}
    @media(max-width:1050px){.sidebar{width:205px}.dashboard-grid{grid-template-columns:1fr}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}}
    @media(max-width:700px){.sidebar{width:65px;padding:15px 7px}.brand{justify-content:center;padding:5px 0 20px}.brand-text,.nav-title,.side-bottom,.nav .nav-text{display:none}.nav{font-size:18px;text-align:center;padding:12px 4px}.topbar{padding:0 14px}.content{padding:18px 13px}.clock{display:none}.operation-grid,.reports-grid{grid-template-columns:1fr}.cards{gap:8px}.card{padding:12px}.metric-value{font-size:22px}}
    @media(max-width:700px){.care-gallery{grid-template-columns:repeat(3,minmax(220px,1fr));overflow-x:auto;padding-bottom:3px;scroll-snap-type:x mandatory}.care-photo{height:140px;scroll-snap-align:start}}
  </style>
</head>
<body>
  <section id="auth-screen" class="auth-screen">
    <div class="auth-card">
      <div class="brand-icon">✚</div>
      <h1 id="auth-title">MedTrack</h1>
      <p id="auth-description">Sign in to your health centre workspace.</p>
      <div id="auth-content"></div>
    </div>
  </section>
  <div id="app-shell" class="shell hidden">
    <aside class="sidebar">
      <div class="brand"><div class="brand-icon">✚</div><div class="brand-text"><strong>MEDTRACK</strong><small>PHARMACY OPERATIONS</small></div></div>
      <div class="nav-title">WORKSPACE</div>
      <button class="nav active" data-page="dashboard">⌂ <span class="nav-text"> Overview</span></button>
      <button class="nav" data-page="healthcentres">＋ <span class="nav-text"> Health centres</span></button>
      <button class="nav" data-page="medicines">✚ <span class="nav-text"> Medicines</span></button>
      <button class="nav" data-page="suppliers">▤ <span class="nav-text"> Suppliers</span></button>
      <button class="nav" data-page="stockrecords">▦ <span class="nav-text"> Stock & inventory</span></button>
      <button class="nav hidden" data-page="expired-medicines">⌛ <span class="nav-text"> Expired medicines</span></button>
      <button class="nav" data-page="operations">↔ <span class="nav-text"> Stock operations</span></button>
      <button class="nav" data-page="requests">⇢ <span class="nav-text"> Requests <span id="request-count" class="badge hidden"></span></span></button>
      <button class="nav" data-page="reports">◷ <span class="nav-text"> Reports & insights</span></button>
      <button class="nav hidden" data-page="patients">♙ <span class="nav-text"> Patients</span></button>
      <button class="nav hidden" data-page="staff">♧ <span class="nav-text"> Staff accounts</span></button>
      <button class="nav hidden" data-page="archive">▣ <span class="nav-text"> Deleted records</span></button>
      <button class="nav hidden" data-page="audit">≋ <span class="nav-text"> Audit log</span></button>
      <div class="side-bottom"><small>DATABASE</small><span id="database-name">Connecting…</span></div>
    </aside>
    <main>
      <header class="topbar"><h1 id="page-title">Overview</h1><span id="clock" class="clock"></span><span id="connection" class="status-pill">Connecting…</span><div id="account-tools" class="account-tools"><span id="account-label"></span><button data-action="change-email">Email</button><button data-action="logout">Sign out</button></div></header>
      <div class="content">
        <section class="page active" id="page-dashboard">
          <div class="page-intro"><h2>Good to see you</h2><p>Your medicine network at a glance. Inventory and the chart update when you refresh.</p></div>
          <div class="care-gallery" aria-label="Healthcare photos">
            <figure class="care-photo">
              <img src="/assets/health-worker.jpg" alt="Healthcare professional in a white coat using a mobile phone" loading="lazy" decoding="async">
              <figcaption><strong>Patient care</strong><span>Visits, reports and follow-ups</span></figcaption>
            </figure>
            <figure class="care-photo">
              <img src="/assets/medicines.jpg" alt="Medicine tablets, capsules and health supplies" loading="lazy" decoding="async">
              <figcaption><strong>Medicines and supplies</strong><span>Inventory, dispensing and replenishment</span></figcaption>
            </figure>
            <figure class="care-photo">
              <img src="/assets/clinical-care.jpg" alt="Stethoscope and tablets for clinical care" loading="lazy" decoding="async">
              <figcaption><strong>Clinical readiness</strong><span>Care teams at every health centre</span></figcaption>
            </figure>
          </div>
          <div class="toolbar">
            <button class="primary" data-action="create-medicine">＋ Add medicine</button>
            <button data-action="receive">⇧ Receive delivery</button>
            <button data-action="dispense">− Dispense</button>
            <span class="spacer"></span>
            <button data-action="refresh">↻ Refresh graph</button>
            <button data-action="export-stock">⇩ Export inventory</button>
          </div>
          <div class="cards" id="metrics"></div>
          <div class="dashboard-grid">
            <div class="panel"><h3>Inventory by medicine</h3><div class="sub">Every catalogue item, including medicines with zero stock</div><div id="chart" class="graph-scroll"></div></div>
            <div class="panel"><h3>Stock alerts <button data-page="stockrecords" style="float:right;padding:3px 5px;color:#4389f5;box-shadow:none">View stock →</button></h3><div class="sub">Low stock, expired, and upcoming expiry</div><div id="alerts"></div></div>
          </div>
          <div class="panel" style="margin-top:14px"><h3>Recent movements</h3><div class="sub">Latest stock activity across health centres</div><div id="recent-movements"></div></div>
        </section>
        <section class="page" id="page-healthcentres"></section>
        <section class="page" id="page-medicines"></section>
        <section class="page" id="page-suppliers"></section>
        <section class="page" id="page-stockrecords"></section>
        <section class="page" id="page-expired-medicines"></section>
        <section class="page" id="page-operations"></section>
        <section class="page" id="page-requests"></section>
        <section class="page" id="page-reports"></section>
        <section class="page" id="page-patients"></section>
        <section class="page" id="page-staff"></section>
        <section class="page" id="page-archive"></section>
        <section class="page" id="page-audit"></section>
      </div>
      <footer class="footer"><span id="message">Ready</span><button data-action="refresh" style="padding:5px 8px;box-shadow:none">↻ Refresh data</button></footer>
    </main>
  </div>
  <dialog id="dialog"><form id="dialog-form"><div class="dialog-head"><h2 id="dialog-title"></h2><button type="button" data-action="close-dialog" aria-label="Close">✕</button></div><div class="dialog-body" id="dialog-fields"></div><div class="dialog-actions"><button type="button" data-action="close-dialog">Cancel</button><button type="submit" class="primary">Save</button></div></form></dialog>
  <div id="toast" class="toast hidden" role="status"></div>
  <script>
    "use strict";
    const state = { dashboard: null, requests: [], staff: [], archivedRecords: [], auditLogs: [], stockFilter: "all", stockSearch: "", search: {}, page: "dashboard", user: null };
    const REQUEST_STATUSES = {
      pending:["approved","rejected","cancelled"],
      approved:["in_progress","completed","cancelled"],
      in_progress:["completed","cancelled"],
      rejected:[],
      completed:[],
      cancelled:[]
    };
    const colors = ["#12b8a6","#4389f5","#8665e8","#f0a23a","#e36a8d","#43a6a0","#7190cc"];
    const pageNames = {dashboard:"Overview",healthcentres:"Health centres",medicines:"Medicine catalogue",suppliers:"Supplier directory",stockrecords:"Stock & inventory","expired-medicines":"Expired medicines",operations:"Stock operations",requests:"Requests",reports:"Reports & insights",patients:"Patients",staff:"Staff accounts",archive:"Deleted records",audit:"Audit log"};
    const entityConfig = {
      healthcentres: {label:"Health centres",columns:[["_id","ID"],["name","Name"],["district","District"],["level","Level"]],fields:[
        ["name","Name","text"],["district","District","text"],["level","Level","select",["HC II","HC III","HC IV","Hospital"]],["longitude","Longitude","number"],["latitude","Latitude","number"]]},
      medicines: {label:"Medicines",columns:[["_id","ID"],["name","Name"],["category","Category"],["unit","Type"],["minLevel","Minimum quantity"]],fields:[
        ["name","Medicine name","text"],["category","Category","select",["Antimalarial","Antibiotic","Painkiller","Rehydration"]],["unit","Medicine type","select",["tablets","capsules","sachets"]],["minLevel","Minimum quantity","number"]]},
      suppliers: {label:"Suppliers",columns:[["_id","ID"],["name","Name"],["contact","Contact"],["supplies","Medicines supplied"]],fields:[
        ["name","Supplier name","text"],["contact","Contact details","text"],["supplies","Medicines supplied","multi","medicines"]]},
      stockrecords: {label:"Stock & inventory",columns:[["centre","Health centre"],["medicine","Medicine"],["quantity","Quantity"],["minLevel","Minimum"],["expiry","Expiry"],["flags","Status"]]}
    };
    function escapeHtml(value) {
      return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
        return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char];
      });
    }
    function displayDate(value) {
      if (!value) return "—";
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
    }
    async function api(path, options) {
      const settings = options || {};
      settings.headers = Object.assign({"content-type":"application/json"}, settings.headers || {});
      settings.credentials = "same-origin";
      const response = await fetch("/api/" + path, settings);
      const payload = await response.json().catch(function () { return {}; });
      if (response.status === 401 && state.user && !path.startsWith("auth/")) {
        state.user = null;
        state.dashboard = null;
        renderAuth("login");
      }
      if (!response.ok) throw new Error(payload.error || "Request failed.");
      return payload;
    }
    function renderAuth(mode, token) {
      const screen = document.getElementById("auth-screen");
      screen.classList.remove("hidden");
      document.getElementById("app-shell").classList.add("hidden");
      const title = document.getElementById("auth-title");
      const description = document.getElementById("auth-description");
      const content = document.getElementById("auth-content");
      let fields = "";
      let heading = "Sign in";
      let intro = "Sign in to your health centre workspace.";
      if (mode === "bootstrap") {
        heading = "Set up your manager account";
        intro = "Create the first manager account. After setup, staff accounts are invitation-only.";
        fields = '<div class="field"><label>Full name</label><input name="name" required minlength="2" autocomplete="name"></div>';
      } else if (mode === "forgot") {
        heading = "Reset password";
        intro = "Enter the account email. System administrators receive a reset link by email or, when using this computer without SMTP, can open a mail draft. Other accounts request a manager's help.";
      } else if (mode === "invite" || mode === "reset") {
        heading = mode === "invite" ? "Accept staff invitation" : "Choose a new password";
        intro = mode === "invite"
          ? "Set a password to activate your account."
          : "Set the password for the account named in the recovery email. For staff accounts, the manager should share the new password through a trusted channel.";
      }
      if (mode !== "invite" && mode !== "reset") {
        fields += '<div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div>';
      }
      if (mode !== "forgot") {
        fields += '<div class="field"><label>Password</label><input name="password" type="password" required minlength="12" maxlength="1024" autocomplete="' + (mode === "login" ? "current-password" : "new-password") + '"></div>';
      }
      content.innerHTML = '<form id="auth-form" data-mode="' + mode + '">' + fields + '<button class="primary" type="submit">' + (mode === "login" ? "Sign in" : mode === "forgot" ? "Request password reset" : mode === "invite" ? "Activate account" : mode === "reset" ? "Update password" : "Create manager account") + '</button></form>' +
        (mode === "login" ? '<div class="auth-links"><button type="button" data-auth-mode="forgot">Forgot password?</button></div>' :
          mode === "forgot" ? '<div class="auth-links"><button type="button" data-auth-mode="login">Back to sign in</button></div>' : "");
      title.textContent = heading;
      description.textContent = intro;
      const form = document.getElementById("auth-form");
      form.onsubmit = function (event) {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(form).entries());
        withError(async function () {
          if (mode === "bootstrap") {
            const result = await api("auth/bootstrap", {method:"POST",body:JSON.stringify(values)});
            state.user = result.user;
            await openWorkspace(result.user);
          } else if (mode === "login") {
            const result = await api("auth/login", {method:"POST",body:JSON.stringify(values)});
            state.user = result.user;
            await openWorkspace(result.user);
          } else if (mode === "forgot") {
            const result = await api("auth/forgot-password", {method:"POST",body:JSON.stringify(values)});
            renderAuth("login");
            if (result.mailtoUrl) offerEmailDraft(result.mailtoUrl, result.message);
            else toast(result.message);
          } else if (mode === "invite") {
            values.token = token;
            const result = await api("auth/accept-invitation", {method:"POST",body:JSON.stringify(values)});
            window.history.replaceState(null, "", window.location.pathname);
            state.user = result.user;
            await openWorkspace(result.user);
          } else {
            values.token = token;
            const result = await api("auth/reset-password", {method:"POST",body:JSON.stringify(values)});
            window.history.replaceState(null, "", window.location.pathname);
            if (result.selfReset || result.systemAdmin) {
              state.user = null;
              renderAuth("login");
              toast("Password updated. Sign in with your new password.");
              return;
            }
            if (!state.user || state.user.role !== "manager") {
              try {
                const session = await api("auth/me");
                state.user = session.user;
              } catch (error) {
                state.user = null;
              }
            }
            if (state.user && state.user.role === "manager") {
              await openWorkspace(state.user);
              navigate("staff");
              toast("Staff password updated. Share it through a trusted channel.");
            } else {
              renderAuth("login");
              toast("Staff password updated. Sign in as manager to continue.");
            }
          }
        });
      };
    }
    async function openWorkspace(user) {
      state.user = user;
      state.page = "dashboard";
      document.querySelectorAll(".page:not(#page-dashboard)").forEach(function (element) {
        element.innerHTML = "";
      });
      document.querySelectorAll(".page").forEach(function (element) {
        element.classList.toggle("active", element.id === "page-dashboard");
      });
      document.querySelectorAll(".nav").forEach(function (element) {
        element.classList.toggle("active", element.dataset.page === "dashboard");
      });
      document.getElementById("auth-screen").classList.add("hidden");
      document.getElementById("app-shell").classList.remove("hidden");
      document.getElementById("account-label").textContent = user.name + " · " + user.role;
      const manager = user.role === "manager" || user.role === "system_admin";
      const systemAdmin = user.role === "system_admin";
      ["healthcentres","medicines","suppliers","operations","requests","reports"].forEach(function (page) {
        document.querySelector('[data-page="' + page + '"]').classList.toggle("hidden", !manager);
      });
      document.querySelector('[data-page="staff"]').classList.toggle("hidden", !manager);
      document.querySelector('[data-page="expired-medicines"]').classList.toggle("hidden", !manager);
      document.querySelector('[data-page="archive"]').classList.toggle("hidden", !systemAdmin);
      document.querySelector('[data-page="audit"]').classList.toggle("hidden", !systemAdmin);
      document.querySelector('[data-page="patients"]').classList.remove("hidden");
      document.querySelector('[data-action="create-medicine"]').classList.toggle("hidden", !systemAdmin);
      document.querySelector('[data-action="receive"]').classList.toggle("hidden", !manager);
      document.querySelector('[data-action="dispense"]').classList.add("hidden");
      document.querySelector('[data-action="export-stock"]').classList.toggle("hidden", !manager);
      createOperationsPage();
      createRequestsPage();
      reportsPage();
      updateClock();
      await refreshData();
    }
    async function initializeApp() {
      const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const inviteToken = hash.get("invite");
      const resetToken = hash.get("reset");
      const emailToken = hash.get("email-change");
      if (emailToken) {
        await api("auth/confirm-email", {method:"POST",body:JSON.stringify({token:emailToken})});
        window.history.replaceState(null, "", window.location.pathname);
        toast("Email address updated. Sign in again if required.");
      }
      if (inviteToken) return renderAuth("invite", inviteToken);
      if (resetToken) return renderAuth("reset", resetToken);
      try {
        const result = await api("auth/me");
        await openWorkspace(result.user);
      } catch (error) {
        const status = await api("auth/status");
        renderAuth(status.initialized ? "login" : "bootstrap");
      }
    }
    function toast(message, error) {
      const element = document.getElementById("toast");
      element.textContent = message;
      element.className = "toast" + (error ? " error" : "");
      window.clearTimeout(toast.timer);
      toast.timer = window.setTimeout(function () { element.className = "toast hidden"; }, 3800);
      document.getElementById("message").textContent = message;
    }
    function offerEmailDraft(mailtoUrl, message) {
      toast(message);
      const element = document.getElementById("toast");
      const link = document.createElement("a");
      link.href = mailtoUrl;
      link.textContent = "Open email app";
      link.style.cssText = "color:#9ff0df;font-weight:800;margin-left:10px";
      element.appendChild(link);
      window.clearTimeout(toast.timer);
      toast.timer = window.setTimeout(function () { element.className = "toast hidden"; }, 30000);
    }
    function withError(action) {
      return Promise.resolve().then(action).catch(function (error) { toast(error.message, true); });
    }
    function navigate(page) {
      if (!pageNames[page]) return;
      if ((page === "archive" || page === "audit") && state.user.role !== "system_admin") return;
      if (["healthcentres","medicines","suppliers","operations","requests","reports","staff"].includes(page)
        && !["manager","system_admin"].includes(state.user.role)) return;
      if (page === "expired-medicines"
        && !["manager","system_admin"].includes(state.user.role)) return;
      state.page = page;
      document.querySelectorAll(".page").forEach(function (element) {
        element.classList.toggle("active", element.id === "page-" + page);
      });
      document.querySelectorAll(".nav").forEach(function (element) {
        element.classList.toggle("active", element.dataset.page === page);
      });
      document.getElementById("page-title").textContent = pageNames[page];
      if (page === "dashboard") refreshData();
      if (page === "stockrecords") loadStock();
      if (page === "expired-medicines") loadExpiredMedicines();
      if (page in entityConfig && page !== "stockrecords") loadEntity(page);
      if (page === "patients") loadPatients();
      if (page === "staff") loadStaff();
      if (page === "requests") loadRequests();
      if (page === "archive") loadArchive();
      if (page === "audit") loadAuditLog();
    }
    function updateClock() {
      document.getElementById("clock").textContent = new Date().toLocaleString([], {weekday:"long",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"});
    }
    function badgeFlags(flags) {
      return (flags || []).length ? flags.map(function (flag) {
        const kind = flag.toLowerCase();
        return '<span class="badge ' + escapeHtml(kind) + '">' + escapeHtml(flag) + '</span>';
      }).join(" ") : '<span class="badge">OK</span>';
    }
    function tableHtml(columns, rows, actions) {
      if (!rows.length) return '<div class="empty">No records found.</div>';
      const head = columns.map(function (column) { return "<th>" + escapeHtml(column[1]) + "</th>"; }).join("");
      const body = rows.map(function (row) {
        const cells = columns.map(function (column) {
          const value = row[column[0]];
          return "<td>" + (column[0] === "flags" ? badgeFlags(value) : escapeHtml(Array.isArray(value) ? value.join(", ") : value)) + "</td>";
        }).join("");
        const actionCell = actions ? '<td><div class="row-actions">' + actions(row) + "</div></td>" : "";
        return "<tr>" + cells + actionCell + "</tr>";
      }).join("");
      return '<div class="table-wrap"><table><thead><tr>' + head + (actions ? "<th>Actions</th>" : "") + "</tr></thead><tbody>" + body + "</tbody></table></div>";
    }
    function entityTable(resource, rows) {
      const config = entityConfig[resource];
      const actions = function (row) {
        const view = '<button data-action="view-entity" data-resource="' + resource + '" data-id="' + row._id + '">View</button>';
        if (state.user.role !== "system_admin") return view;
        return view + '<button data-action="edit-entity" data-resource="' + resource + '" data-id="' + row._id + '">Edit</button><button class="danger" data-action="archive-entity" data-resource="' + resource + '" data-id="' + row._id + '">Delete</button>';
      };
      return tableHtml(config.columns, rows, actions);
    }
    function renderEntityPage(resource, records) {
      const config = entityConfig[resource];
      const page = document.getElementById("page-" + resource);
      const search = escapeHtml(state.search[resource] || "");
      const displayRecords = resource === "suppliers" && state.dashboard
        ? records.map(function (record) {
          const names = new Map(state.dashboard.medicines.map(function (medicine) {
            return [medicine._id, medicine.name];
          }));
          return Object.assign({}, record, {
            supplies: record.supplies.map(function (id) { return names.get(id) || "Unknown medicine"; }),
          });
        })
        : records;
      const createButton = state.user.role === "system_admin"
        ? '<button class="primary" data-action="create-entity" data-resource="' + resource + '">＋ Add new</button>'
        : "";
      page.innerHTML = '<div class="page-intro"><h2>' + escapeHtml(config.label) + '</h2><p>Search and review ' + escapeHtml(config.label.toLowerCase()) + '. Removed records are archived for the system administrator.</p></div><div class="toolbar"><input data-search="' + resource + '" value="' + search + '" placeholder="Search by name"><span class="spacer"></span><button data-action="export-entity" data-resource="' + resource + '">⇩ Export CSV</button>' + createButton + '</div><div id="table-' + resource + '">' + entityTable(resource, displayRecords) + "</div>";
    }
    async function loadEntity(resource) {
      const query = state.search[resource] || "";
      const rows = await api(resource + "?search=" + encodeURIComponent(query));
      renderEntityPage(resource, rows);
    }
    async function loadPatients() {
      const query = encodeURIComponent(state.search.patients || "");
      const patients = await api("patients?search=" + query);
      const actions = function (patient) {
        return '<button data-action="view-patient" data-id="' + patient._id + '">Open record</button>' +
          (state.user.role === "doctor" ? '<button data-action="add-visit" data-id="' + patient._id + '">Doctor report</button>' : "") +
          (["manager","system_admin"].includes(state.user.role)
            ? '<button class="danger" data-action="archive-patient" data-id="' + patient._id + '">Delete</button>'
            : "");
      };
      const rows = patients.map(function (patient) {
        return Object.assign({}, patient, {dateOfBirth:displayDate(patient.dateOfBirth)});
      });
      document.getElementById("page-patients").innerHTML =
        '<div class="page-intro"><h2>Patients</h2><p>Patient records and care history for your health centre.</p></div>' +
        '<div class="toolbar"><input data-patient-search value="' + escapeHtml(state.search.patients || "") + '" placeholder="Search patients by name"><span class="spacer"></span>' +
        (["manager","system_admin"].includes(state.user.role) ? "" : '<button class="primary" data-action="create-patient">＋ Register patient</button>') +
        '</div>' + tableHtml([["_id","Patient ID"],["name","Patient"],["gender","Gender"],["dateOfBirth","Date of birth"],["phone","Phone"]], rows, actions);
    }
    function createRequestsPage() {
      document.getElementById("page-requests").innerHTML =
        '<div class="page-intro"><h2>Requests</h2><p>Supplier orders use an email draft. Centre transfers are sent to the destination manager’s MedTrack inbox, where both centres can track progress.</p></div>' +
        '<div class="toolbar"><button class="primary" data-action="create-request" data-request-type="supplier">＋ Supplier order</button>' +
        '<button data-action="create-request" data-request-type="transfer">↔ Centre transfer</button></div>' +
        '<div class="panel"><h3>Centre transfer inbox & progress</h3><div class="sub">Incoming requests for your centre and the status of requests you have sent.</div><div id="transfer-requests-table"><div class="empty">Loading requests…</div></div></div>' +
        '<div class="panel" style="margin-top:14px"><h3>Supplier orders</h3><div id="supplier-requests-table"><div class="empty">Loading requests…</div></div></div>' +
        '<div class="notice">Only supplier orders open an email draft. Transfer requests are delivered to the assigned destination manager inside MedTrack. Status changes do not adjust inventory.</div>';
    }
    async function loadRequests() {
      if (!state.dashboard) await referenceOptions();
      const session = await api("auth/me");
      state.user = session.user;
      document.getElementById("account-label").textContent = state.user.name + " · " + state.user.role;
      state.requests = await api("requests");
      const centres = new Map(state.dashboard.centres.map(function (row) { return [row._id, row.name]; }));
      const suppliers = new Map(state.dashboard.suppliers.map(function (row) { return [row._id, row.name]; }));
      const medicines = new Map(state.dashboard.medicines.map(function (row) { return [row._id, row.name]; }));
      const pendingIncoming = state.requests.filter(function (request) {
        return request.requestType === "transfer"
          && request.status === "pending"
          && (state.user.healthCentreId == null || request.destinationCentreId === state.user.healthCentreId);
      }).length;
      const requestCount = document.getElementById("request-count");
      requestCount.textContent = pendingIncoming ? String(pendingIncoming) : "";
      requestCount.classList.toggle("hidden", pendingIncoming === 0);
      const rows = state.requests.map(function (request) {
        const location = request.requestType === "supplier"
          ? (centres.get(request.centreId) || "Unknown centre")
          : (centres.get(request.sourceCentreId) || "Unknown centre") + " → " + (centres.get(request.destinationCentreId) || "Unknown centre");
        const direction = request.requestType === "supplier"
          ? "Supplier order"
          : state.user.healthCentreId == null
            ? "Network"
            : request.destinationCentreId === state.user.healthCentreId
              ? "Incoming"
              : "Outgoing";
        return {
          _id:request._id,
          type:request.requestType === "supplier" ? "Supplier order" : "Centre transfer",
          direction:direction,
          recipient:request.requestType === "supplier"
            ? suppliers.get(request.supplierId) || request.recipientName
            : request.recipientName,
          location:location,
          medicine:medicines.get(request.medicineId) || "Unknown medicine",
          quantity:request.quantity,
          status:request.status.replace("_", " "),
          updated:new Date(request.updatedAt).toLocaleString()
        };
      });
      const actions = function (row) {
        const request = state.requests.find(function (item) { return item._id === row._id; });
        const availableStatuses = request && requestStatusesForUser(request);
        const canUpdate = availableStatuses && availableStatuses.length;
        return '<button data-action="view-request" data-id="' + escapeHtml(row._id) + '">Progress</button>' +
          (canUpdate ? '<button data-action="update-request" data-id="' + escapeHtml(row._id) + '">Update status</button>' : "");
      };
      const columns = [["_id","Request ID"],["direction","Inbox / outbox"],["recipient","Other party"],["location","Centre(s)"],["medicine","Medicine"],["quantity","Quantity"],["status","Status"],["updated","Last updated"]];
      document.getElementById("transfer-requests-table").innerHTML = tableHtml(
        columns,
        rows.filter(function (row) { return row.type === "Centre transfer"; }),
        actions,
      );
      document.getElementById("supplier-requests-table").innerHTML = tableHtml(
        columns,
        rows.filter(function (row) { return row.type === "Supplier order"; }),
        actions,
      );
    }
    async function requestForm(requestType) {
      const data = await referenceOptions();
      if (!data.centres.length || !data.medicines.length
        || (requestType === "supplier" && !data.suppliers.length)) {
        throw new Error("Add the required medicines, centres, and suppliers before creating a request.");
      }
      const definitions = requestType === "supplier"
        ? [
          {key:"supplierId",label:"Supplier",type:"select",options:data.suppliers.map(function (row) { return {value:row._id,label:row.name}; })},
          {key:"centreId",label:"Deliver to health centre",type:"select",options:data.centres.map(function (row) { return {value:row._id,label:row.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (row) { return {value:row._id,label:row.name}; })},
          {key:"quantity",label:"Quantity",type:"number"},
          {key:"recipientEmail",label:"Supplier email",type:"email"}
        ]
        : [
          {key:"sourceCentreId",label:"Requesting health centre",type:"select",options:data.centres
            .filter(function (row) { return state.user.healthCentreId == null || row._id === state.user.healthCentreId; })
            .map(function (row) { return {value:row._id,label:row.name}; })},
          {key:"destinationCentreId",label:"Other health centre",type:"select",options:data.centres.map(function (row) { return {value:row._id,label:row.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (row) { return {value:row._id,label:row.name}; })},
          {key:"quantity",label:"Quantity",type:"number"}
        ];
      openForm(requestType === "supplier" ? "Request supplier order" : "Request centre transfer", definitions, null, async function (values) {
        values.requestType = requestType;
        const result = await api("requests", {method:"POST",body:JSON.stringify(values)});
        await loadRequests();
        if (result.mailtoUrl) offerEmailDraft(result.mailtoUrl, result.message);
        else toast(result.message);
      });
    }
    function requestStatusesForUser(request) {
      const available = REQUEST_STATUSES[request.status] || [];
      if (state.user.healthCentreId == null) return available;
      if (request.requestType === "transfer") {
        const isDestination = request.destinationCentreId === state.user.healthCentreId;
        const isSource = request.sourceCentreId === state.user.healthCentreId
          || request.createdById === state.user.id;
        return available.filter(function (status) {
          return isDestination
            ? ["approved","rejected","in_progress"].includes(status)
            : isSource && ["completed","cancelled"].includes(status);
        });
      }
      return request.centreId === state.user.healthCentreId
        || request.createdById === state.user.id
        ? available
        : [];
    }
    async function updateRequestForm(id) {
      const request = state.requests.find(function (item) { return item._id === id; });
      if (!request) throw new Error("Request not found; refresh and try again.");
      const nextStatuses = requestStatusesForUser(request);
      if (!nextStatuses.length) throw new Error("This request is already closed.");
      openForm("Update request progress", [
        {key:"status",label:"New status",type:"select",options:nextStatuses.map(function (status) {
          return {value:status,label:status.replace("_", " ")};
        })},
        {key:"note",label:"Progress note (optional)",type:"text",required:false}
      ], null, async function (values) {
        await api("requests/" + encodeURIComponent(id), {method:"PATCH",body:JSON.stringify(values)});
        await loadRequests();
        toast("Request progress updated.");
      });
    }
    function viewRequestProgress(id) {
      const request = state.requests.find(function (item) { return item._id === id; });
      if (!request) throw new Error("Request not found; refresh and try again.");
      const form = document.getElementById("dialog-form");
      const status = function (value) { return escapeHtml(value.replace("_", " ")); };
      document.getElementById("dialog-title").textContent =
        (request.requestType === "supplier" ? "Supplier order" : "Centre transfer") + " · Progress";
      document.getElementById("dialog-fields").innerHTML =
        '<div class="detail-item"><strong>Current status:</strong> ' + status(request.status) + '</div>' +
        '<h3>Progress history</h3>' +
        request.history.map(function (entry) {
          return '<div class="alert-line"><strong>' + status(entry.status) + '</strong><span>by ' +
            escapeHtml(entry.byName) + '</span><span class="spacer"></span><span>' +
            escapeHtml(new Date(entry.at).toLocaleString()) + '</span></div>' +
            (entry.note ? '<div class="sub" style="padding:0 0 8px 10px">' + escapeHtml(entry.note) + '</div>' : "");
        }).join("");
      form.onsubmit = null;
      form.querySelector('[type="submit"]').classList.add("hidden");
      document.getElementById("dialog").showModal();
    }
    async function viewPatient(patientId, tab) {
      state.patient = await api("patients/" + patientId);
      state.patientTab = tab || "profile";
      renderPatientDetails();
    }
    function renderPatientDetails() {
      const patient = state.patient;
      const dialog = document.getElementById("dialog");
      const form = document.getElementById("dialog-form");
      document.getElementById("dialog-title").textContent = patient.name + " · Patient " + patient._id;
      const tabs = ["profile","reports","medications"];
      const titles = {profile:"Details",reports:"Doctor reports",medications:"Medication history"};
      let panel;
      if (state.patientTab === "profile") {
        const values = [
          ["Gender",patient.gender],["Date of birth",displayDate(patient.dateOfBirth)],["Phone",patient.phone],
          ["Address",patient.address],["Allergies",patient.allergies],["Health centre",patient.healthCentreId]
        ];
        panel = '<div class="detail-grid">' + values.map(function (item) {
          const value = item[1] == null || item[1] === "" ? "—" : item[1];
          return '<div class="detail-item"><strong>' + escapeHtml(item[0]) + "</strong>" + escapeHtml(value) + "</div>";
        }).join("") + "</div>";
      } else if (state.patientTab === "reports") {
        panel = patient.visits.length ? patient.visits.map(function (visit) {
          return '<div class="panel" style="margin-bottom:10px"><div class="sub">' + escapeHtml(new Date(visit.at).toLocaleString()) + " · " + escapeHtml(visit.doctorName) +
            '</div><p><strong>Complaint:</strong> ' + escapeHtml(visit.complaint) + '</p><p><strong>Diagnosis:</strong> ' + escapeHtml(visit.diagnosis) +
            '</p><p><strong>Doctor report:</strong><br>' + escapeHtml(visit.report) + "</p></div>";
        }).join("") : '<div class="empty">No doctor reports recorded.</div>';
      } else {
        const medicationRows = patient.visits.map(function (visit) {
          return {date:displayDate(visit.at),medicine:visit.medication.name,dosage:visit.medication.dosage,quantity:visit.medication.quantity,doctor:visit.doctorName};
        });
        panel = tableHtml([["date","Date"],["medicine","Medicine"],["dosage","Dosage"],["quantity","Quantity"],["doctor","Administered by"]], medicationRows);
      }
      document.getElementById("dialog-fields").innerHTML =
        '<div class="patient-tabs">' + tabs.map(function (value) {
          return '<button type="button" class="' + (state.patientTab === value ? "active" : "") + '" data-patient-tab="' + value + '">' + titles[value] + "</button>";
        }).join("") + "</div>" + panel;
      form.onsubmit = null;
      form.querySelector('[type="submit"]').classList.add("hidden");
      if (!dialog.open) dialog.showModal();
    }
    async function createPatient() {
      const definitions = [
        {key:"name",label:"Full name",type:"text"},
        {key:"gender",label:"Gender",type:"select",options:["Female","Male","Other"]},
        {key:"dateOfBirth",label:"Date of birth",type:"date"},
        {key:"phone",label:"Phone number",type:"text"},
        {key:"address",label:"Village / address",type:"text"},
        {key:"allergies",label:"Known allergies",type:"text"},
      ];
      openForm("Register patient", definitions, null, async function (values) {
        const result = await api("patients", {method:"POST",body:JSON.stringify(values)});
        toast("Patient registered with ID " + result.id + ".");
        await loadPatients();
      });
    }
    async function addDoctorVisit(patientId) {
      const data = await referenceOptions();
      const medicines = data.medicines.filter(function (medicine) {
        const stock = data.stock.find(function (record) {
          return record.medicineId === medicine._id && record.centreId === state.user.healthCentreId;
        });
        return Boolean(stock && stock.quantity > 0 && !stock.flags.includes("EXPIRED"));
      }).map(function (medicine) {
        const stock = data.stock.find(function (record) {
          return record.medicineId === medicine._id && record.centreId === state.user.healthCentreId;
        });
        return {value:medicine._id,label:medicine.name + " · " + (stock ? stock.quantity : 0) + " in stock"};
      });
      if (!medicines.length) throw new Error("No medicines are currently in stock at your health centre.");
      openForm("Doctor report and medication", [
        {key:"complaint",label:"Presenting complaint",type:"textarea"},
        {key:"diagnosis",label:"Diagnosis",type:"text"},
        {key:"report",label:"Doctor's report",type:"textarea"},
        {key:"medicineId",label:"Medicine administered",type:"select",options:medicines},
        {key:"quantity",label:"Quantity issued",type:"number"},
        {key:"dosage",label:"Dosage / instructions",type:"text"},
      ], null, async function (values) {
        await api("patients/" + patientId + "/visits", {method:"POST",body:JSON.stringify(values)});
        toast("Doctor report saved and stock deducted.");
        await viewPatient(patientId, "reports");
        await refreshData();
        navigate("patients");
      });
    }
    async function loadStaff() {
      const staff = await api("staff");
      state.staff = staff;
      const systemAdmin = state.user.role === "system_admin";
      const rows = staff.map(function (account) {
        const isCurrentUser = account.id === state.user.id;
        const isSystemAdminAccount = account.role === "system_admin";
        const canManageAccount = !isCurrentUser && !isSystemAdminAccount
          && (systemAdmin || (account.healthCentreId === state.user.healthCentreId
            && ["receptionist","doctor"].includes(account.role)));
        return Object.assign({}, account, {
          status:account.active ? "Active" : "Disabled",
          actions:(canManageAccount
            ? '<button data-action="reset-staff-password" data-id="' + escapeHtml(account.id) + '">Reset password</button>'
            : "") + (account.id !== state.user.id
              && !isSystemAdminAccount
              && (systemAdmin || (account.healthCentreId === state.user.healthCentreId
                && ["receptionist","doctor"].includes(account.role)))
              ? '<button data-action="toggle-staff" data-id="' + escapeHtml(account.id) + '" data-active="' + (!account.active) + '">' +
                (account.active ? "Disable" : "Enable") + "</button>"
              : "") + (account.id !== state.user.id && account.role === "manager"
                && systemAdmin
                ? '<button data-action="assign-staff-centre" data-id="' + escapeHtml(account.id) + '">Assign centre</button>'
                : ""),
        });
      });
      document.getElementById("page-staff").innerHTML =
        '<div class="page-intro"><h2>' + (systemAdmin ? "Health-centre managers and staff" : "Your health-centre staff") +
        '</h2><p>' + (systemAdmin
          ? "Invite managers for health centres, administer staff access, and reset staff passwords."
          : "Invite receptionists and doctors for your assigned centre and manage their access.") + '</p></div>' +
        '<div class="toolbar"><span class="spacer"></span><button class="primary" data-action="invite-staff">＋ Invite staff</button></div>' +
        tableHtml([["name","Name"],["email","Email"],["role","Role"],["healthCentreId","Health centre ID"],["status","Status"]], rows, function (row) { return row.actions; });
    }
    async function loadArchive() {
      state.archivedRecords = await api("archive");
      const rows = state.archivedRecords.map(function (entry) {
        const record = entry.record || {};
        const summary = record.name || record.patientName || record.medicine
          || record.doctorName || record.email || ("Record " + entry.recordId);
        return {
          archiveId:entry._id,
          resource:entry.resource,
          recordId:entry.recordId,
          summary:summary,
          deletedAt:displayDate(entry.deletedAt),
          deletedByName:entry.deletedByName,
          actions:'<button data-action="restore-archive" data-id="' + escapeHtml(entry._id) + '">Restore</button>',
        };
      });
      document.getElementById("page-archive").innerHTML =
        '<div class="page-intro"><h2>Deleted records</h2><p>Archived records are retained indefinitely. Only the system administrator can view or restore them.</p></div>' +
        '<div style="margin-top:14px">' + tableHtml([["resource","Record type"],["recordId","Record ID"],["summary","Summary"],["deletedAt","Archived"],["deletedByName","Archived by"]], rows, function (row) { return row.actions; }) + '</div>';
    }
    async function loadAuditLog() {
      state.auditLogs = await api("audit");
      const rows = state.auditLogs.map(function (entry) {
        return {
          at:displayDate(entry.at),
          actorName:entry.actorName,
          action:entry.action,
          resource:entry.resource,
          recordId:entry.recordId == null ? "" : entry.recordId,
          details:JSON.stringify(entry.details || {}),
        };
      });
      document.getElementById("page-audit").innerHTML =
        '<div class="page-intro"><h2>Audit log</h2><p>Recent account, archive, and administrative actions, newest first.</p></div>' +
        tableHtml([["at","When"],["actorName","Staff account"],["action","Action"],["resource","Area"],["recordId","Record"],["details","Details"]], rows);
    }
    async function inviteStaff() {
      const data = await referenceOptions();
      const systemAdmin = state.user.role === "system_admin";
      const fields = [
        {key:"name",label:"Full name",type:"text"},
        {key:"email",label:"Email",type:"email"},
        {key:"role",label:"Role",type:"select",options:systemAdmin ? ["manager"] : ["receptionist","doctor"]},
      ];
      if (systemAdmin) fields.push({key:"healthCentreId",label:"Assigned health centre",type:"select",options:data.centres.map(function (centre) {
          return {value:centre._id,label:centre.name};
        })});
      openForm(systemAdmin ? "Invite a health-centre manager" : "Invite health-centre staff", fields, null, async function (values) {
        const result = await api("auth/invitations", {method:"POST",body:JSON.stringify(values)});
        offerEmailDraft(result.mailtoUrl, result.message);
        await loadStaff();
      });
    }
    async function assignStaffCentre(id) {
      const account = state.staff.find(function (item) { return item.id === id; });
      if (!account || account.role !== "manager") throw new Error("Manager account not found.");
      const data = await referenceOptions();
      openForm("Assign manager to a health centre", [
        {key:"healthCentreId",label:"Assigned health centre",type:"select",options:data.centres.map(function (centre) {
          return {value:centre._id,label:centre.name};
        })}
      ], account, async function (values) {
        await api("staff/" + encodeURIComponent(id), {
          method:"PATCH",
          body:JSON.stringify({healthCentreId:Number(values.healthCentreId)})
        });
        await loadStaff();
        toast("Manager centre assignment updated.");
      });
      const centreControl = document.querySelector("#dialog-form [name=healthCentreId]");
      centreControl.required = true;
    }
    function changeEmail() {
      openForm("Change account email", [
        {key:"email",label:"New email address",type:"email"},
        {key:"password",label:"Current password",type:"password"},
      ], null, async function (values) {
        const result = await api("auth/change-email", {method:"POST",body:JSON.stringify(values)});
        offerEmailDraft(result.mailtoUrl, result.message);
      });
    }
    function stockColumns() {
      return entityConfig.stockrecords.columns;
    }
    async function loadExpiredMedicines() {
      const records = await api("expired-stock");
      const rows = records.map(function (record) {
        return Object.assign({}, record, {
          expiry:displayDate(record.expiry),
          quarantinedAt:displayDate(record.quarantinedAt),
          status:"Archived after valid restock",
        });
      });
      document.getElementById("page-expired-medicines").innerHTML =
        '<div class="page-intro"><h2>Expired medicines</h2><p>Expired lots quarantined when valid replacement stock was received. These medicines are retained for review and cannot be dispensed.</p></div>' +
        tableHtml([["centre","Health centre"],["medicine","Medicine"],["quantity","Expired quantity"],["expiry","Expiry date"],["quarantinedAt","Archived on"],["status","Status"]], rows);
    }
    async function loadStock() {
      const query = new URLSearchParams({filter:state.stockFilter,search:state.stockSearch});
      const rows = await api("stockrecords?" + query.toString());
      const page = document.getElementById("page-stockrecords");
      const filter = '<select data-stock-filter><option value="all">All stock</option><option value="low">Low stock</option><option value="expiring">Expiring soon</option><option value="expired">Expired</option></select>';
      const table = tableHtml(stockColumns(), rows.map(function (row) {
        return Object.assign({}, row, {expiry:displayDate(row.expiry)});
      }), function (row) {
        if (row.quarantined) return '<span class="badge low">Quarantined expired lot</span>';
        const view = '<button data-action="view-stock" data-centre-id="' + row.centreId + '" data-medicine-id="' + row.medicineId + '">View</button>';
        return state.user.role === "manager"
          ? view + '<button data-action="edit-stock" data-centre-id="' + row.centreId + '" data-medicine-id="' + row.medicineId + '">Adjust</button><button class="danger" data-action="archive-stock" data-centre-id="' + row.centreId + '" data-medicine-id="' + row.medicineId + '">Delete</button>'
          : view;
      });
      page.innerHTML = '<div class="page-intro"><h2>Stock & inventory</h2><p>Search by medicine or centre and filter low, expiring, or expired stock. Expired lots are retained separately and cannot be issued or transferred. Clinical staff can view stock but cannot adjust it.</p></div><div class="toolbar"><input data-stock-search value="' + escapeHtml(state.stockSearch) + '" placeholder="Search medicine / centre">' + filter + '<span class="spacer"></span>' + (state.user.role === "manager" ? '<button data-action="export-stock">⇩ Export CSV</button><button class="primary" data-action="create-stock">＋ Add stock</button>' : "") + '</div>' + table;
      page.querySelector("[data-stock-filter]").value = state.stockFilter;
    }
    function renderMetrics(totals) {
      const metrics = [
        ["Health centres",totals.centres,totals.suppliers + " registered suppliers","#4389f5","⌂"],
        ["Medicine types",totals.medicines,totals.stockRecords + " stock records","#8665e8","✚"],
        ["Units in stock",totals.units.toLocaleString(),totals.low + " low-stock alerts","#12b8a6","▦"],
        ["Attention needed",totals.alerts,totals.low + " low · " + totals.expired + " expired · " + totals.expiring + " expiring","#f0a23a","!"]
      ];
      document.getElementById("metrics").innerHTML = metrics.map(function (item) {
        return '<div class="card"><div class="metric-icon" style="background:' + item[3] + '">' + item[4] + '</div><div class="metric-title">' + item[0].toUpperCase() + '</div><div class="metric-value">' + item[1] + '</div><div class="metric-detail">' + item[2] + "</div></div>";
      }).join("");
    }
    function renderChart(chart) {
      const target = document.getElementById("chart");
      if (!chart.length) {
        target.innerHTML = '<div class="empty">Add medicines to see them on the inventory graph.</div>';
        return;
      }
      const max = Math.max(1, ...chart.map(function (item) { return item.quantity; }));
      target.innerHTML = chart.map(function (item, index) {
        const width = item.quantity ? Math.max(1, item.quantity / max * 100) : 1;
        return '<div class="chart-row"><div class="chart-label" title="' + escapeHtml(item.name) + '">' + escapeHtml(item.name) + '</div><div class="chart-track"><div class="chart-bar" style="width:' + width + "%;background:" + colors[index % colors.length] + '"></div></div><div class="chart-value">' + item.quantity.toLocaleString() + " " + escapeHtml(item.unit) + "</div></div>";
      }).join("");
    }
    function renderAlerts(alerts) {
      const target = document.getElementById("alerts");
      if (!alerts.length) {
        target.innerHTML = '<div class="empty">All clear — no stock alerts.</div>';
        return;
      }
      target.innerHTML = alerts.slice(0, 9).map(function (row) {
        const status = row.flags.includes("EXPIRED") ? "EXPIRED" : row.flags.includes("LOW") ? "LOW STOCK" : "EXP " + displayDate(row.expiry);
        const color = status === "LOW STOCK" || status === "EXPIRED" ? "#bd4d59" : "#9a6b1f";
        return '<div class="alert-line"><span style="color:' + color + '">●</span><strong>' + escapeHtml(row.medicine) + '</strong><span style="color:#78869a">· ' + escapeHtml(row.centre) + '</span><span class="spacer"></span><span class="badge ' + (color === "#bd4d59" ? "low" : "expiring") + '">' + status + "</span></div>";
      }).join("");
    }
    function renderMovements(movements, targetId) {
      const rows = movements.map(function (movement) {
        return {
          when: new Date(movement.at).toLocaleString(),
          type: movement.type,
          medicineId: movement.medicineId,
          quantity: movement.quantity,
          centre: movement.centreId == null ? (movement.fromCentreId || "") + " → " + (movement.toCentreId || "") : movement.centreId,
          reference: movement.patientRef || movement.note || ""
        };
      });
      const columns = [["when","When"],["type","Movement"],["medicineId","Medicine"],["quantity","Quantity"],["centre","Centre"],["reference","Reference"]];
      document.getElementById(targetId).innerHTML = tableHtml(columns, rows);
    }
    async function refreshData() {
      const data = await api("dashboard");
      state.dashboard = data;
      renderMetrics(data.totals);
      renderChart(data.chart);
      renderAlerts(data.alerts);
      renderMovements(data.movements, "recent-movements");
      document.getElementById("database-name").textContent = data.transactionsSupported ? DB_LABEL + " · ACID enabled" : DB_LABEL + " · standalone mode";
      document.getElementById("connection").textContent = "● Database connected";
      if (state.page === "stockrecords") await loadStock();
      if (state.page in entityConfig && state.page !== "stockrecords") await loadEntity(state.page);
      if (state.user.role === "manager") await loadRequests();
      toast("Dashboard, stock, alerts, and graph refreshed.");
    }
    function fieldsFor(resource, existing) {
      const definitions = entityConfig[resource].fields.map(function (field) {
        return {key:field[0],label:field[1],type:field[2],options:field[3] || []};
      });
      if (resource === "suppliers") {
        definitions[2].options = state.dashboard.medicines.map(function (medicine) {
          return {value:medicine._id,label:medicine.name};
        });
      }
      if (resource === "healthcentres" && existing) {
        existing.longitude = existing.location.coordinates[0];
        existing.latitude = existing.location.coordinates[1];
      }
      return definitions;
    }
    function openForm(title, definitions, existing, onSave) {
      const dialog = document.getElementById("dialog");
      const form = document.getElementById("dialog-form");
      form.querySelector('[type="submit"]').classList.remove("hidden");
      document.getElementById("dialog-title").textContent = title;
      document.getElementById("dialog-fields").innerHTML = definitions.map(function (field) {
        const value = existing && existing[field.key] != null ? existing[field.key] : "";
        let control;
        if (field.type === "select" || field.type === "multi") {
          const multi = field.type === "multi";
          const options = field.options.map(function (option) {
            const optionValue = typeof option === "object" ? option.value : option;
            const optionLabel = typeof option === "object" ? option.label : option;
            const selected = multi ? (value || []).map(String).includes(String(optionValue)) : String(value) === String(optionValue);
            return '<option value="' + escapeHtml(optionValue) + '"' + (selected ? " selected" : "") + ">" + escapeHtml(optionLabel) + "</option>";
          }).join("");
          const required = field.required === false ? "" : " required";
          control = '<select name="' + field.key + '"' + (multi ? " multiple" : required) + ">" + (multi ? "" : '<option value="">Choose…</option>') + options + "</select>";
        } else {
          const numeric = field.type === "number";
          const inputType = numeric ? "number" : field.type === "date" ? "date" : field.type === "email" ? "email" : field.type === "password" ? "password" : "text";
          const inputValue = field.type === "date" && value
            ? String(value).slice(0, 10)
            : value;
          control = field.type === "textarea"
            ? '<textarea name="' + field.key + '"' + (field.required === false ? "" : " required") + ' rows="4" style="width:100%;border:1px solid #dfe6ef;border-radius:8px;padding:10px;font:inherit"></textarea>'
            : '<input name="' + field.key + '" type="' + inputType + '"' + (numeric ? ' step="any"' : "") + (field.type === "password" ? ' minlength="12" maxlength="1024"' : "") + ' value="' + escapeHtml(inputValue) + '"' + (field.required === false ? "" : " required") + ">";
        }
        return '<div class="field"><label>' + escapeHtml(field.label) + "</label>" + control + "</div>";
      }).join("");
      form.onsubmit = function (event) {
        event.preventDefault();
        const values = {};
        definitions.forEach(function (field) {
          const control = form.elements[field.key];
          if (field.type === "multi") {
            values[field.key] = Array.from(control.selectedOptions).map(function (option) { return Number(option.value); });
          } else if (field.type === "number") {
            values[field.key] = Number(control.value);
          } else {
            values[field.key] = control.value;
          }
        });
        dialog.close();
        withError(function () { return onSave(values); });
      };
      dialog.showModal();
    }
    function showDetails(title, record) {
      const dialog = document.getElementById("dialog");
      const form = document.getElementById("dialog-form");
      document.getElementById("dialog-title").textContent = title;
      document.getElementById("dialog-fields").innerHTML =
        '<pre style="white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;color:#40546b">' +
        escapeHtml(JSON.stringify(record, null, 2)) + "</pre>";
      form.onsubmit = null;
      form.querySelector('[type="submit"]').classList.add("hidden");
      dialog.showModal();
    }
    async function createEntity(resource) {
      if (!state.dashboard) await refreshData();
      openForm("Add " + entityConfig[resource].label.replace(/s$/, ""), fieldsFor(resource), null, async function (values) {
        const result = await api(resource, {method:"POST",body:JSON.stringify(values)});
        toast("Record added" + (result.id ? " (ID " + result.id + ")" : "") + ".");
        await refreshData();
      });
    }
    async function editEntity(resource, id) {
      const record = await api(resource + "/" + id);
      openForm("Edit " + (record.name || entityConfig[resource].label), fieldsFor(resource, record), record, async function (values) {
        await api(resource + "/" + id, {method:"PATCH",body:JSON.stringify(values)});
        toast("Record updated.");
        await refreshData();
      });
    }
    async function deleteEntity(resource, id) {
      if (!window.confirm("Archive this record? The system administrator can review and restore it later.")) return;
      await api(resource + "/" + id, {method:"DELETE"});
      toast("Record archived.");
      await refreshData();
    }
    function dateInputDefault() {
      return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,10);
    }
    async function referenceOptions() {
      if (!state.dashboard) state.dashboard = await api("dashboard");
      return state.dashboard;
    }
    async function stockForm(existing) {
      const data = await referenceOptions();
      const definitions = existing
        ? [{key:"quantity",label:"Quantity",type:"number"},{key:"expiry",label:"Expiry date",type:"date"}]
        : [
          {key:"centreId",label:"Health centre",type:"select",options:data.centres.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"quantity",label:"Quantity",type:"number"},
          {key:"expiry",label:"Expiry date",type:"date"}
        ];
      openForm(existing ? "Adjust stock" : "Add stock", definitions, existing || {expiry:dateInputDefault()}, async function (values) {
        const route = existing ? "stockrecords/" + existing.centreId + ":" + existing.medicineId : "stockrecords";
        await api(route, {method:existing ? "PATCH" : "POST",body:JSON.stringify(values)});
        toast(existing ? "Stock updated." : "Stock record created.");
        await refreshData();
      });
    }
    async function operationForm(kind) {
      const data = await referenceOptions();
      let title;
      let definitions;
      let route;
      if (kind === "dispense") {
        title = "Dispense medicine"; route = "actions/dispense";
        definitions = [
          {key:"centreId",label:"Health centre",type:"select",options:data.centres.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"quantity",label:"Quantity",type:"number"},{key:"patientRef",label:"Patient reference",type:"text"}
        ];
      } else if (kind === "receive") {
        title = "Receive delivery"; route = "actions/receive";
        definitions = [
          {key:"supplierId",label:"Supplier",type:"select",options:data.suppliers.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"centreId",label:"Health centre",type:"select",options:data.centres.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"quantity",label:"Quantity received",type:"number"},{key:"expiry",label:"Expiry date",type:"date"}
        ];
      } else {
        title = "Transfer stock"; route = "actions/transfer";
        definitions = [
          {key:"sourceId",label:"Source centre",type:"select",options:data.centres.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"destinationId",label:"Destination centre",type:"select",options:data.centres.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"quantity",label:"Quantity",type:"number"}
        ];
      }
      if (definitions.some(function (field) { return field.options && field.options.length === 0; })) {
        throw new Error("Add the required medicines, centres, and suppliers before this operation.");
      }
      openForm(title, definitions, kind === "receive" ? {expiry:dateInputDefault()} : null, async function (values) {
        await api(route, {method:"POST",body:JSON.stringify(values)});
        toast(kind === "rollback-demo" ? "Rollback verified; stock remained unchanged." : title + " completed and movement recorded.");
        await refreshData();
      });
    }
    async function showMovements() {
      const movements = await api("movements");
      renderMovements(movements, "movement-history");
    }
    async function createOperationsPage() {
      const page = document.getElementById("page-operations");
      const operations = [
        ["Receive delivery","Increase stock from an approved supplier.","#12b8a6","＋","receive"],
        ["Transfer stock","Move stock between health centres and keep an audit trail.","#8665e8","↔","transfer"],
        ["Test transaction rollback","Verify that a failed transfer leaves stock unchanged (replica set required).","#e35d6a","↶","rollback-demo"]
      ];
      page.innerHTML = '<div class="page-intro"><h2>Stock operations</h2><p>Record important stock movements with validation and an audit trail.</p></div><div class="operation-grid">' + operations.map(function (item) {
        return '<div class="panel operation"><div class="operation-icon" style="background:' + item[2] + '">' + item[3] + '</div><div><h3>' + item[0] + '</h3><p>' + item[1] + '</p></div><button data-action="' + item[4] + '">Open →</button></div>';
      }).join("") + '<div class="panel operation"><div class="operation-icon" style="background:#f0a23a">◷</div><div><h3>Movement history</h3><p>Review the latest 100 inventory movement records.</p></div><button data-action="movements">Open →</button></div></div><div class="notice">ACID transactions require MongoDB to run as a replica set. Stock updates are still supported in standalone mode, but multi-document rollback is unavailable.</div><div class="panel" style="margin-top:15px"><h3>Movement history</h3><div class="sub">Latest 100 audit records</div><div id="movement-history"><div class="empty">Choose Movement history to load records.</div></div></div>';
    }
    function reportsPage() {
      const reports = [
        ["All inventory","Stock position for each medicine and health centre.","#4389f5","all-stock"],
        ["Reorder watchlist","Find stock below its configured minimum quantity.","#e35d6a","low-stock"],
        ["Expiry forecast","Filter stock expiring within a chosen number of days.","#f0a23a","expiring"],
        ["Nearby availability","Find centres with stock near a geographic location.","#12b8a6","nearest"]
      ];
      document.getElementById("page-reports").innerHTML = '<div class="page-intro"><h2>Reports & insights</h2><p>Review stock risk and export operational data for ' + (state.user.role === "system_admin" ? "all health centres" : "your assigned centre") + '.</p></div><div class="reports-grid">' + reports.map(function (item) {
        return '<div class="panel report-card"><div class="report-stripe" style="background:' + item[2] + '"></div><div class="copy"><h3>' + item[0] + '</h3><p>' + item[1] + '</p></div><button data-action="' + item[3] + '">Run →</button></div>';
      }).join("") + '</div>' + (state.user.role === "system_admin"
        ? '<div class="toolbar" style="margin-top:15px"><button data-action="seed">Load sample data</button><button class="danger" data-action="reset">Reset database (archive first)</button></div>'
        : "") + '<div id="report-output"></div>';
    }
    function renderReport(title, columns, rows) {
      const target = document.getElementById("report-output");
      target.innerHTML = '<div class="panel" style="margin-top:12px"><div class="toolbar"><h3 style="margin:0">' + escapeHtml(title) + " · " + rows.length + ' records</h3><span class="spacer"></span><button data-action="export-report">⇩ Export CSV</button></div><div id="report-table">' + tableHtml(columns, rows) + "</div></div>";
      state.report = {title:title,columns:columns,rows:rows};
    }
    async function runReport(kind) {
      if (kind === "nearest") {
        const data = await referenceOptions();
        openForm("Find nearby medicine", [
          {key:"medicineId",label:"Medicine",type:"select",options:data.medicines.map(function (r) { return {value:r._id,label:r.name}; })},
          {key:"longitude",label:"Longitude",type:"number"},
          {key:"latitude",label:"Latitude",type:"number"}
        ], {longitude:32.50,latitude:0.70}, async function (values) {
          const query = new URLSearchParams(values);
          const rows = await api("reports/nearest?" + query.toString());
          renderReport("Nearby centres with medicine",[["_id","ID"],["name","Health centre"],["district","District"],["distanceKm","Distance (km)"],["quantity","In stock"]],rows.map(function (row) { return Object.assign({},row,{distanceKm:row.distanceKm.toFixed(1)}); }));
        });
        return;
      }
      if (kind === "expiring") {
        const days = window.prompt("Show medicines expiring within how many days?", "40");
        if (days === null) return;
        const parsed = Number(days);
        if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("Enter a positive whole number of days.");
        const cutoff = Date.now() + parsed * 86400000;
        const rows = state.dashboard.stock.filter(function (row) { return new Date(row.expiry).getTime() <= cutoff; });
        renderReport("Expiring within " + parsed + " days",stockColumns(),rows.map(function (row) { return Object.assign({},row,{expiry:displayDate(row.expiry)}); }));
        return;
      }
      const rows = kind === "low-stock" ? state.dashboard.stock.filter(function (row) { return row.flags.includes("LOW"); }) : state.dashboard.stock;
      renderReport(kind === "low-stock" ? "Low stock watchlist" : "All inventory",stockColumns(),rows.map(function (row) { return Object.assign({},row,{expiry:displayDate(row.expiry)}); }));
    }
    function downloadCsv(title, columns, rows) {
      const quote = function (value) { return '"' + String(value == null ? "" : value).replace(/"/g, '""') + '"'; };
      const lines = [columns.map(function (column) { return quote(column[1]); }).join(",")];
      rows.forEach(function (row) {
        lines.push(columns.map(function (column) {
          const value = row[column[0]];
          return quote(Array.isArray(value) ? value.join(", ") : value);
        }).join(","));
      });
      const blob = new Blob(["\ufeff" + lines.join("\r\n")], {type:"text/csv;charset=utf-8"});
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = title.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"") + ".csv";
      link.click();
      URL.revokeObjectURL(link.href);
      toast("CSV export downloaded.");
    }
    async function seedData() {
      await api("seed",{method:"POST",body:"{}"});
      await refreshData();
      toast("Sample records loaded into empty collections.");
    }
    async function resetData() {
      if (!window.confirm("Delete all data in " + DB_LABEL + "? This cannot be undone.")) return;
      await api("reset",{method:"DELETE",body:"{}"});
      await refreshData();
      toast("Database reset.");
    }
    document.addEventListener("click", function (event) {
      const authMode = event.target.closest("[data-auth-mode]");
      if (authMode) { renderAuth(authMode.dataset.authMode); return; }
      const patientTab = event.target.closest("[data-patient-tab]");
      if (patientTab) {
        state.patientTab = patientTab.dataset.patientTab;
        renderPatientDetails();
        return;
      }
      const pageControl = event.target.closest("[data-page]");
      if (pageControl) { navigate(pageControl.dataset.page); return; }
      const button = event.target.closest("[data-action]");
      if (!button) return;
      const action = button.dataset.action;
      const resource = button.dataset.resource;
      const id = button.dataset.id;
      withError(async function () {
        if (action === "refresh") await refreshData();
        else if (action === "logout") {
          await api("auth/logout",{method:"POST",body:"{}"});
          state.user = null;
          state.dashboard = null;
          state.patient = null;
          document.getElementById("page-patients").innerHTML = "";
          document.getElementById("page-staff").innerHTML = "";
          document.getElementById("dialog").close();
          renderAuth("login");
        }
        else if (action === "change-email") changeEmail();
        else if (action === "create-request") await requestForm(button.dataset.requestType);
        else if (action === "view-request") viewRequestProgress(id);
        else if (action === "update-request") await updateRequestForm(id);
        else if (action === "create-patient") await createPatient();
        else if (action === "view-patient") await viewPatient(id);
        else if (action === "add-visit") await addDoctorVisit(id);
        else if (action === "invite-staff") await inviteStaff();
        else if (action === "assign-staff-centre") await assignStaffCentre(id);
        else if (action === "toggle-staff") {
          await api("staff/" + id,{method:"PATCH",body:JSON.stringify({active:button.dataset.active === "true"})});
          await loadStaff();
        }
        else if (action === "reset-staff-password") {
          const result = await api("staff/" + id + "/reset-password",{method:"POST",body:"{}"});
          offerEmailDraft(result.mailtoUrl, result.message);
        }
        else if (action === "create-medicine") await createEntity("medicines");
        else if (action === "create-entity") await createEntity(resource);
        else if (action === "view-entity") {
          const record = await api(resource + "/" + id);
          showDetails(entityConfig[resource].label.replace(/s$/, ""),record);
        }
        else if (action === "edit-entity") await editEntity(resource,id);
        else if (action === "archive-entity") await deleteEntity(resource,id);
        else if (action === "create-stock") await stockForm(null);
        else if (action === "view-stock") {
          const centreId = Number(button.dataset.centreId);
          const medicineId = Number(button.dataset.medicineId);
          const record = state.dashboard.stock.find(function (item) { return item.centreId === centreId && item.medicineId === medicineId; });
          if (!record) throw new Error("Stock record not found; refresh and try again.");
          showDetails("Stock record",record);
        }
        else if (action === "edit-stock") {
          const row = state.dashboard.stock.find(function (item) { return item.centreId === Number(button.dataset.centreId) && item.medicineId === Number(button.dataset.medicineId); });
          if (!row) throw new Error("Stock record not found; refresh and try again.");
          await stockForm(row);
        } else if (action === "archive-stock") {
          if (window.confirm("Delete this stock record?")) {
            await api("stockrecords/" + button.dataset.centreId + ":" + button.dataset.medicineId,{method:"DELETE",body:"{}"});
            await refreshData();
            toast("Stock record deleted.");
          }
        } else if (action === "restore-archive") {
          await api("archive/" + encodeURIComponent(id) + "/restore", {method:"POST",body:"{}"});
          await loadArchive();
          await refreshData();
        }         else if (["dispense","receive","transfer","rollback-demo"].includes(action)) await operationForm(action);
        else if (action === "movements") await showMovements();
        else if (action === "all-stock" || action === "low-stock" || action === "expiring" || action === "nearest") await runReport(action);
        else if (action === "seed") await seedData();
        else if (action === "reset") await resetData();
        else if (action === "export-stock") downloadCsv("inventory",stockColumns(),state.dashboard.stock);
        else if (action === "export-entity") {
          const records = await api(resource);
          downloadCsv(resource,entityConfig[resource].columns,records);
        } else if (action === "export-report" && state.report) downloadCsv(state.report.title,state.report.columns,state.report.rows);
        else if (action === "close-dialog") document.getElementById("dialog").close();
      });
    });
    document.addEventListener("input", function (event) {
      if (event.target.matches("[data-search]")) {
        const resource = event.target.dataset.search;
        state.search[resource] = event.target.value;
        window.clearTimeout(event.target.searchTimer);
        event.target.searchTimer = window.setTimeout(function () { withError(function () { return loadEntity(resource); }); },250);
      }
      if (event.target.matches("[data-stock-search]")) {
        state.stockSearch = event.target.value;
        window.clearTimeout(event.target.searchTimer);
        event.target.searchTimer = window.setTimeout(function () { withError(loadStock); },250);
      }
      if (event.target.matches("[data-patient-search]")) {
        state.search.patients = event.target.value;
        window.clearTimeout(event.target.searchTimer);
        event.target.searchTimer = window.setTimeout(function () { withError(loadPatients); },250);
      }
    });
    document.addEventListener("change", function (event) {
      if (event.target.matches("[data-stock-filter]")) {
        state.stockFilter = event.target.value;
        withError(loadStock);
      }
    });
    document.addEventListener("DOMContentLoaded", function () {});
    document.getElementById("dialog").addEventListener("click", function (event) {
      if (event.target === event.currentTarget) event.currentTarget.close();
    });
    const DB_LABEL = ${JSON.stringify(DB_NAME)};
    updateClock();
    window.setInterval(updateClock,30000);
    window.setInterval(function () {
      if (state.user && state.user.role === "manager") withError(loadRequests);
    }, 30000);
    initializeApp().catch(function (error) {
      document.getElementById("connection").textContent = "● Database error";
      document.getElementById("connection").style.background = "#fff0ef";
      document.getElementById("connection").style.color = "#bd4d59";
      renderAuth("login");
      toast(error.message,true);
    });
  </script>
</body>
</html>`;

if (require.main === module) {
  start();
}

module.exports = {
  APP_HTML,
  buildHealthCentre,
  buildMedicine,
  buildPatient,
  buildRequest,
  buildSupplier,
  canUpdateRequestStatus,
  createSmtpMailer,
  decorateStock,
  getListenHost,
  getPublicBaseUrl,
  getSmtpConfiguration,
  listQuarantinedStock,
  listStockRecords,
  migrateInitialSystemAdministrator,
  passwordResetRequestDraft,
  putStock,
  requestsVisibleTo,
  restoreArchivedRecord,
  sampleData,
  sendSystemAdminPasswordReset,
  setupDatabase,
  start,
  stockPipeline,
};
