"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const app = require("../medicine_tracking_system.js");
const auth = require("../auth.js");

test("Render binds publicly and uses its external URL for application links", () => {
  assert.equal(app.getListenHost({}), "127.0.0.1");
  assert.equal(app.getListenHost({ RENDER: "true" }), "0.0.0.0");
  assert.equal(app.getListenHost({ RENDER_EXTERNAL_URL: "https://medtrack.onrender.com" }), "0.0.0.0");
  assert.equal(app.getPublicBaseUrl({}, 4000), "http://127.0.0.1:4000");
  assert.equal(
    app.getPublicBaseUrl({ RENDER_EXTERNAL_URL: "https://medtrack.onrender.com" }),
    "https://medtrack.onrender.com",
  );
  assert.equal(
    app.getPublicBaseUrl({
      APP_BASE_URL: "https://clinic.example.com",
      RENDER_EXTERNAL_URL: "https://medtrack.onrender.com",
    }),
    "https://clinic.example.com",
  );
});

test("valid medicine entries preserve category, unit, and minimum quantity", () => {
  assert.deepEqual(app.buildMedicine({
    name: "  Amoxicillin ",
    category: "Antibiotic",
    unit: "capsules",
    minLevel: 20,
  }), {
    name: "Amoxicillin",
    category: "Antibiotic",
    unit: "capsules",
    minLevel: 20,
  });
});

test("medicine validation rejects unsupported categories and negative minimums", () => {
  assert.throws(() => app.buildMedicine({
    name: "Medicine",
    category: "Unknown",
    unit: "tablets",
    minLevel: 2,
  }), /Category must be one of/);
  assert.throws(() => app.buildMedicine({
    name: "Medicine",
    category: "Antibiotic",
    unit: "tablets",
    minLevel: -1,
  }), /Minimum quantity must be an integer/);
});

test("health-centre validation stores a GeoJSON point", () => {
  const centre = app.buildHealthCentre({
    name: "West Clinic",
    district: "Luwero",
    level: "HC III",
    longitude: 32.5,
    latitude: 0.8,
  });
  assert.deepEqual(centre.location, {
    type: "Point",
    coordinates: [32.5, 0.8],
  });
});

test("health-centre validation rejects out-of-range coordinates", () => {
  assert.throws(() => app.buildHealthCentre({
    name: "West Clinic",
    district: "Luwero",
    level: "HC III",
    longitude: 181,
    latitude: 0,
  }), /Longitude must be between/);
});

test("patient registration stores validated details and its assigned centre", () => {
  const patient = app.buildPatient({
    name: "  Alex Doe ",
    gender: "Other",
    dateOfBirth: "1990-04-12",
    phone: "0700000000",
    address: "Central district",
    allergies: "",
  }, 7);
  assert.equal(patient.name, "Alex Doe");
  assert.equal(patient.healthCentreId, 7);
  assert.equal(patient.dateOfBirth.toISOString(), "1990-04-12T00:00:00.000Z");
  assert.throws(() => app.buildPatient({
    name: "Alex Doe",
    gender: "Unknown",
    dateOfBirth: "1990-04-12",
  }, 7), /Gender must be one of/);
});

test("supplier medicine references are normalized and deduplicated", () => {
  assert.deepEqual(app.buildSupplier({
    name: "  NMS ",
    contact: "0700000000",
    supplies: [101, "102", 101],
  }), {
    name: "NMS",
    contact: "0700000000",
    supplies: [101, 102],
  });
});

test("stock decorations identify low, expired, and soon-to-expire records", () => {
  const base = Date.now();
  const records = app.decorateStock([
    { medicine: "Low", quantity: 1, minLevel: 2, expiry: new Date(base + 200 * 86400000) },
    { medicine: "Expired", quantity: 3, minLevel: 2, expiry: new Date(base - 86400000) },
    { medicine: "Expiring", quantity: 3, minLevel: 2, expiry: new Date(base + 5 * 86400000) },
    { medicine: "Healthy", quantity: 3, minLevel: 2, expiry: new Date(base + 200 * 86400000) },
  ]);
  assert.deepEqual(records.map((record) => record.flags), [
    ["LOW"],
    ["EXPIRED"],
    ["EXPIRING"],
    [],
  ]);
});

test("sample data retains all original medicine, centre, supplier, and stock records", () => {
  const samples = app.sampleData();
  assert.equal(samples.healthcentres.length, 5);
  assert.equal(samples.medicines.length, 5);
  assert.equal(samples.suppliers.length, 5);
  assert.equal(samples.stockrecords.length, 8);
});

test("browser interface includes every medicine in its scrollable inventory chart", () => {
  const match = app.APP_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "browser script should be present");
  assert.doesNotThrow(() => new Function(match[1]));
  assert.match(match[1], /state\.dashboard\.stock/);
  assert.match(match[1], /inventory graph/i);
  assert.match(match[1], /function offerEmailDraft/);
  assert.match(match[1], /Open email app/);
  assert.match(app.APP_HTML, /src="\/assets\/health-worker\.jpg"/);
  assert.match(app.APP_HTML, /src="\/assets\/medicines\.jpg"/);
  assert.match(app.APP_HTML, /src="\/assets\/clinical-care\.jpg"/);
});

test("staff account helpers normalize email and enforce strong password length", () => {
  assert.equal(auth.normalizeEmail("  User@Example.org "), "user@example.org");
  assert.throws(() => auth.normalizeEmail("not-an-email"), /valid email/);
  assert.throws(() => auth.normalizeEmail("user@example.org,attacker@example.org"), /valid email/);
  assert.throws(() => auth.validatePassword("short"), /12 and 1024/);
});

test("password hashes verify without storing plaintext and reject wrong passwords", async () => {
  const encoded = await auth.hashPassword("correct-horse-battery");
  assert.notEqual(encoded, "correct-horse-battery");
  assert.equal(await auth.verifyPassword("correct-horse-battery", encoded), true);
  assert.equal(await auth.verifyPassword("incorrect-password", encoded), false);
});

test("one-time tokens are random and stored as one-way hashes", () => {
  const first = auth.createToken();
  const second = auth.createToken();
  assert.notEqual(first.token, second.token);
  assert.equal(auth.hashToken(first.token), first.hash);
  assert.notEqual(first.hash, first.token);
});
