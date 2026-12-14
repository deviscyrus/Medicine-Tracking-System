"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const app = require("../medicine_tracking_system.js");
const auth = require("../auth.js");

function makeResetTokenStore(recentRequest = null) {
  const inserted = [];
  const deleted = [];
  const database = {
    collection(name) {
      if (name !== "auth_tokens") throw new Error(`Unexpected collection: ${name}`);
      return {
        findOne: async () => recentRequest,
        deleteMany: async (filter) => deleted.push(filter),
        insertOne: async (document) => inserted.push(document),
        deleteOne: async (filter) => deleted.push(filter),
      };
    },
  };
  return { database, inserted, deleted };
}

function makeRestoreDatabase(archivedRecords, initialActive = {}) {
  const archives = archivedRecords.map((record) => ({ ...record }));
  const active = {
    healthcentres: [...(initialActive.healthcentres || [])],
    medicines: [...(initialActive.medicines || [])],
    suppliers: [...(initialActive.suppliers || [])],
    stockrecords: [...(initialActive.stockrecords || [])],
    expired_stock: [...(initialActive.expired_stock || [])],
    patients: [...(initialActive.patients || [])],
    patient_visits: [...(initialActive.patient_visits || [])],
  };
  const auditLogs = [];
  function matches(record, filter) {
    return Object.entries(filter).every(([key, value]) => {
      if (key === "restoredAt" && value && value.$exists === false) return record.restoredAt === undefined;
      return record[key] === value;
    });
  }
  const database = {
    collection(name) {
      if (name === "record_archive") {
        return {
          findOne: async (filter) => archives.find((record) => matches(record, filter)) || null,
          updateOne: async (filter, update) => {
            const record = archives.find((entry) => matches(entry, filter));
            if (!record) return { modifiedCount: 0 };
            Object.assign(record, update.$set);
            return { modifiedCount: 1 };
          },
        };
      }
      if (name === "audit_logs") return { insertOne: async (entry) => auditLogs.push(entry) };
      if (name === "users") return { updateMany: async () => ({ modifiedCount: 0 }) };
      return {
        findOne: async (filter) => active[name].find((record) => matches(record, filter)) || null,
        insertOne: async (record) => active[name].push(record),
        deleteOne: async (filter) => {
          const index = active[name].findIndex((record) => matches(record, filter));
          if (index < 0) return { deletedCount: 0 };
          active[name].splice(index, 1);
          return { deletedCount: 1 };
        },
      };
    },
  };
  return { database, archives, active, auditLogs };
}

function makeStockDatabase(existingStock) {
  const active = existingStock ? [{ ...existingStock }] : [];
  const expired = [];
  const movements = [];
  function matches(record, filter) {
    return Object.entries(filter).every(([key, value]) => record[key] === value);
  }
  const database = {
    collection(name) {
      if (name === "stockrecords") {
        return {
          findOne: async (filter) => active.find((record) => matches(record, filter)) || null,
          deleteOne: async (filter) => {
            const index = active.findIndex((record) => matches(record, filter));
            if (index < 0) return { deletedCount: 0 };
            active.splice(index, 1);
            return { deletedCount: 1 };
          },
          updateOne: async (filter, update) => {
            let record = active.find((entry) => matches(entry, filter));
            if (!record && update.$setOnInsert) {
              record = { ...filter, ...update.$setOnInsert, _id: "new-stock-record" };
              active.push(record);
            }
            if (!record) return { matchedCount: 0 };
            for (const [field, value] of Object.entries(update.$inc || {})) {
              record[field] = (record[field] || 0) + value;
            }
            Object.assign(record, update.$set || {});
            for (const [field, value] of Object.entries(update.$min || {})) {
              if (!record[field] || new Date(value) < new Date(record[field])) record[field] = value;
            }
            return { matchedCount: 1 };
          },
        };
      }
      if (name === "expired_stock") {
        return {
          updateOne: async (filter, update) => {
            if (expired.some((record) => matches(record, filter))) return { upsertedCount: 0 };
            expired.push({ ...filter, ...update.$setOnInsert });
            return { upsertedCount: 1 };
          },
          deleteOne: async (filter) => {
            const index = expired.findIndex((record) => matches(record, filter));
            if (index < 0) return { deletedCount: 0 };
            expired.splice(index, 1);
            return { deletedCount: 1 };
          },
        };
      }
      if (name === "stock_movements") {
        return { insertOne: async (movement) => movements.push(movement) };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
  return { database, active, expired, movements };
}

test("SMTP settings use TLS defaults and reject incomplete authentication", () => {
  const config = app.getSmtpConfiguration({
    SMTP_HOST: "smtp.example.test",
    SMTP_PORT: "465",
    SMTP_USER: "sender@example.test",
    SMTP_PASSWORD: "test-password",
  });
  assert.equal(config.secure, true);
  assert.equal(config.from, "sender@example.test");
  assert.throws(() => app.getSmtpConfiguration({}), /SMTP_HOST/);
  assert.throws(() => app.getSmtpConfiguration({
    SMTP_HOST: "smtp.example.test",
    MAIL_FROM: "sender@example.test",
    SMTP_USER: "sender@example.test",
  }), /both SMTP_USER and SMTP_PASSWORD/);
});

test("SMTP mailer loads a transport without exposing credentials", async () => {
  const mailer = await app.createSmtpMailer({
    SMTP_HOST: "smtp.example.test",
    SMTP_PORT: "587",
    SMTP_USER: "sender@example.test",
    SMTP_PASSWORD: "test-password",
    MAIL_FROM: "MedTrack <no-reply@example.test>",
  });
  assert.equal(mailer.from, "MedTrack <no-reply@example.test>");
  assert.equal(typeof mailer.transport.sendAsync, "function");
});

test("system-admin forgot-password emails the reset token and stores only its hash", async () => {
  const tokenStore = makeResetTokenStore();
  const sent = [];
  const user = {
    _id: "admin-1",
    email: "admin@example.test",
    role: "system_admin",
    active: true,
  };
  const database = {
    collection(name) {
      if (name === "users") return { findOne: async () => user };
      return tokenStore.database.collection(name);
    },
  };
  const mailer = {
    from: "MedTrack <no-reply@example.test>",
    transport: { sendAsync: async (message) => sent.push(message) },
  };

  const response = await app.passwordResetRequestDraft(
    user.email,
    database,
    () => mailer,
    false,
    { SMTP_HOST: "smtp.example.test" },
  );

  assert.equal(response.mailtoUrl, undefined);
  assert.match(response.message, /instructions have been sent/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, user.email);
  const token = sent[0].text.match(/#reset=([a-f0-9]+)/)[1];
  assert.equal(tokenStore.inserted.length, 1);
  assert.equal(tokenStore.inserted[0]._id, auth.hashToken(token));
  assert.equal(tokenStore.inserted[0].userId, user._id);
  assert.equal(tokenStore.deleted.length, 1);
});

test("local admin forgot-password opens a mail draft instead of requiring SMTP", async () => {
  const tokenStore = makeResetTokenStore();
  const user = {
    _id: "admin-1",
    email: "admin@example.test",
    role: "system_admin",
    active: true,
  };
  const database = {
    collection(name) {
      if (name === "users") return { findOne: async () => user };
      return tokenStore.database.collection(name);
    },
  };
  const response = await app.passwordResetRequestDraft(
    user.email,
    database,
    () => { throw new Error("SMTP should not be used for local mail drafts"); },
    true,
    {},
  );
  const draft = new URL(response.mailtoUrl);
  const token = draft.searchParams.get("body").match(/#reset=([a-f0-9]+)/)[1];

  assert.equal(draft.protocol, "mailto:");
  assert.equal(draft.pathname, user.email);
  assert.equal(tokenStore.inserted[0]._id, auth.hashToken(token));
  assert.match(response.message, /send the reset link/);
});

test("remote admin forgot-password requires SMTP and does not issue a token", async () => {
  const tokenStore = makeResetTokenStore();
  const user = {
    _id: "admin-1",
    email: "admin@example.test",
    role: "system_admin",
    active: true,
  };
  const database = {
    collection(name) {
      if (name === "users") return { findOne: async () => user };
      return tokenStore.database.collection(name);
    },
  };

  await assert.rejects(
    app.passwordResetRequestDraft(user.email, database, undefined, false, {}),
    /Configure SMTP to send administrator reset links to remote users/,
  );
  assert.equal(tokenStore.inserted.length, 0);
});

test("failed system-admin reset email removes its unusable token and reports failure", async () => {
  const { database, inserted, deleted } = makeResetTokenStore();
  const mailer = {
    from: "MedTrack <no-reply@example.test>",
    transport: { sendAsync: async () => { throw new Error("SMTP delivery failed"); } },
  };

  await assert.rejects(
    app.sendSystemAdminPasswordReset(
      { _id: "admin-1", email: "admin@example.test" },
      database,
      () => mailer,
    ),
    /SMTP delivery failed/,
  );
  assert.equal(inserted.length, 1);
  assert.equal(deleted.length, 2);
});

function makeAdminMigrationDatabase({ migrationComplete = false, requestedRole = "manager" } = {}) {
  const writes = [];
  let accountLookups = 0;
  const database = {
    collection(name) {
      if (name === "auth_setup") {
        return {
          findOne: async () => migrationComplete ? { complete: true } : null,
          updateOne: async (...args) => writes.push({ collection: name, operation: "updateOne", args }),
        };
      }
      if (name === "users") {
        return {
          findOne: async () => {
            accountLookups += 1;
            return accountLookups === 1
              ? { _id: "legacy-account", role: "system_admin", active: true }
              : { _id: "requested-account", role: requestedRole, active: true };
          },
          updateOne: async (...args) => writes.push({ collection: name, operation: "updateOne", args }),
        };
      }
      if (name === "sessions" || name === "auth_tokens") {
        return {
          deleteMany: async (...args) => writes.push({ collection: name, operation: "deleteMany", args }),
        };
      }
      if (name === "audit_logs") {
        return {
          insertOne: async (...args) => writes.push({ collection: name, operation: "insertOne", args }),
        };
      }
      throw new Error(`Unexpected collection: ${name}`);
    },
  };
  return { database, writes };
}

for (const scenario of [
  {
    name: "make the requested account a manager before promoting it",
    migrationComplete: false,
    requestedRole: "doctor",
  },
  {
    name: "disable the legacy account after an earlier promotion was completed",
    migrationComplete: true,
    requestedRole: "system_admin",
  },
]) {
  test(scenario.name, async () => {
    const { database, writes } = makeAdminMigrationDatabase(scenario);
    await app.migrateInitialSystemAdministrator(database);

    const requestedAccountUpdates = writes.filter((write) => (
      write.collection === "users"
      && write.operation === "updateOne"
      && write.args[0]._id === "requested-account"
    ));
    assert.deepEqual(
      requestedAccountUpdates.map((write) => write.args[1].$set.role),
      ["manager", "system_admin"],
    );
    const disabledLegacyUser = writes.find((write) => (
      write.collection === "users"
      && write.operation === "updateOne"
      && write.args[0]._id === "legacy-account"
    ));
    assert.equal(disabledLegacyUser.args[1].$set.active, false);
    assert.equal(writes.some((write) => (
      write.collection === "sessions"
      && write.args[0].userId === "legacy-account"
    )), true);
    assert.equal(writes.some((write) => (
      write.collection === "auth_tokens"
      && write.args[0].userId === "legacy-account"
    )), true);
    assert.equal(writes.some((write) => (
      write.collection === "auth_setup"
      && write.args[1].$set.complete === true
      && write.args[1].$set.managerPromotionCompleted === true
    )), true);
  });
}

test("restoring stock automatically restores its archived health centre and medicine", async () => {
  const { database, archives, active, auditLogs } = makeRestoreDatabase([
    {
      _id: "delete-stock",
      resource: "stockrecords",
      recordId: "stock-1",
      record: { _id: "stock-1", centreId: "centre-1", medicineId: "medicine-1" },
    },
    {
      _id: "delete-centre",
      resource: "healthcentres",
      recordId: "centre-1",
      record: { _id: "centre-1", name: "Central Clinic" },
    },
    {
      _id: "delete-medicine",
      resource: "medicines",
      recordId: "medicine-1",
      record: { _id: "medicine-1", name: "Amoxicillin" },
    },
  ]);
  const actor = { _id: "admin-1", name: "System Admin" };

  const restored = await app.restoreArchivedRecord("delete-stock", actor, database);

  assert.deepEqual(restored, { resource: "stockrecords", recordId: "stock-1" });
  assert.deepEqual(active.stockrecords, [{ _id: "stock-1", centreId: "centre-1", medicineId: "medicine-1" }]);
  assert.deepEqual(active.healthcentres, [{ _id: "centre-1", name: "Central Clinic" }]);
  assert.deepEqual(active.medicines, [{ _id: "medicine-1", name: "Amoxicillin" }]);
  assert.equal(archives.every((record) => record.restoredAt instanceof Date), true);
  assert.equal(auditLogs.length, 3);
});

test("restoring a quarantined expired lot restores its required parents", async () => {
  const { database, active } = makeRestoreDatabase([
    {
      _id: "delete-expired-stock",
      resource: "expired_stock",
      recordId: "expired-1",
      record: {
        _id: "expired-1",
        centreId: 3,
        medicineId: 101,
        quantity: 18,
        expiry: new Date("2020-01-01T00:00:00.000Z"),
        recorded: new Date("2019-12-01T00:00:00.000Z"),
        quarantinedAt: new Date("2020-01-02T00:00:00.000Z"),
      },
    },
    {
      _id: "delete-centre",
      resource: "healthcentres",
      recordId: 3,
      record: { _id: 3, name: "Central Clinic" },
    },
    {
      _id: "delete-medicine",
      resource: "medicines",
      recordId: 101,
      record: { _id: 101, name: "Coartem" },
    },
  ]);

  const restored = await app.restoreArchivedRecord(
    "delete-expired-stock",
    { _id: "admin-1", name: "System Admin" },
    database,
  );

  assert.deepEqual(restored, { resource: "expired_stock", recordId: "expired-1" });
  assert.equal(active.expired_stock.length, 1);
  assert.equal(active.healthcentres.length, 1);
  assert.equal(active.medicines.length, 1);
});

test("restoring an archived record with a conflicting active name fails without writes", async () => {
  const { database, archives, active, auditLogs } = makeRestoreDatabase([
    {
      _id: "delete-medicine",
      resource: "medicines",
      recordId: "medicine-1",
      record: { _id: "medicine-1", name: "Amoxicillin" },
    },
  ], {
    medicines: [{ _id: "medicine-2", name: "Amoxicillin" }],
  });

  await assert.rejects(
    app.restoreArchivedRecord("delete-medicine", { _id: "admin-1", name: "System Admin" }, database),
    /original name is already in use/,
  );
  assert.deepEqual(active.medicines, [{ _id: "medicine-2", name: "Amoxicillin" }]);
  assert.equal(archives[0].restoredAt, undefined);
  assert.equal(auditLogs.length, 0);
});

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

test("supplier requests start pending with a normalized recipient and progress history", () => {
  const request = app.buildRequest({
    requestType: "supplier",
    supplierId: 201,
    centreId: 4,
    medicineId: 102,
    quantity: 24,
    recipientEmail: "  ORDERS@Supplier.Example ",
  }, { _id: "manager-1", name: "Clinic Manager" }, "NMS");
  assert.equal(request.requestType, "supplier");
  assert.equal(request.status, "pending");
  assert.equal(request.recipientEmail, "orders@supplier.example");
  assert.equal(request.quantity, 24);
  assert.equal(request.history.length, 1);
  assert.equal(request.history[0].status, "pending");
  assert.equal(request.history[0].byName, "Clinic Manager");
});

test("transfer requests do not require email and reject identical centres", () => {
  const manager = { _id: "manager-1", name: "Clinic Manager" };
  const request = app.buildRequest({
    requestType: "transfer",
    sourceCentreId: 3,
    destinationCentreId: 4,
    medicineId: 101,
    quantity: 1,
  }, manager, "Other Clinic");
  assert.equal(request.status, "pending");
  assert.equal(request.destinationCentreId, 4);
  assert.equal(Object.hasOwn(request, "recipientEmail"), false);
  assert.throws(() => app.buildRequest({
    requestType: "transfer",
    sourceCentreId: 3,
    destinationCentreId: 3,
    medicineId: 101,
    quantity: 1,
  }, manager, "Clinic"), /must be different/);
  assert.throws(() => app.buildRequest({
    requestType: "supplier",
    supplierId: 201,
    centreId: 3,
    medicineId: 101,
    quantity: 1,
    recipientEmail: "not-an-email",
  }, manager, "Supplier"), /valid email/);
});

test("centre transfer requests are visible to both centres and status actions are role-scoped", () => {
  const transfer = {
    requestType: "transfer",
    createdById: "source-manager",
    sourceCentreId: 3,
    destinationCentreId: 4,
  };
  const destinationManager = { _id: "destination-manager", role: "manager", healthCentreId: 4 };
  const sourceManager = { _id: "source-manager", role: "manager", healthCentreId: 3 };
  const unrelatedManager = { _id: "other-manager", role: "manager", healthCentreId: 5 };
  assert.deepEqual(app.requestsVisibleTo(destinationManager), {
    $or: [
      { createdById: "destination-manager" },
      { requestType: "supplier", centreId: 4 },
      { requestType: "transfer", sourceCentreId: 4 },
      { requestType: "transfer", destinationCentreId: 4 },
    ],
  });
  assert.equal(app.canUpdateRequestStatus(destinationManager, transfer, "approved"), true);
  assert.equal(app.canUpdateRequestStatus(destinationManager, transfer, "completed"), false);
  assert.equal(app.canUpdateRequestStatus(sourceManager, transfer, "completed"), true);
  assert.equal(app.canUpdateRequestStatus(sourceManager, transfer, "approved"), false);
  assert.equal(app.canUpdateRequestStatus(unrelatedManager, transfer, "approved"), false);
  assert.equal(app.canUpdateRequestStatus(
    { _id: "unassigned-manager", role: "manager" },
    transfer,
    "approved",
  ), false);
  assert.equal(app.canUpdateRequestStatus(
    { _id: "system-admin", role: "system_admin" },
    transfer,
    "approved",
  ), true);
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

test("replenishing an expired centre stock quarantines the old lot and refreshes active stock", async () => {
  const oldStock = {
    _id: "expired-stock-1",
    centreId: 3,
    medicineId: 101,
    quantity: 18,
    expiry: new Date("2020-01-01T00:00:00.000Z"),
    recorded: new Date("2019-12-01T00:00:00.000Z"),
  };
  const { database, active, expired, movements } = makeStockDatabase(oldStock);
  const newExpiry = new Date("2030-06-15T00:00:00.000Z");

  await app.putStock(null, 3, 101, 42, newExpiry, database);

  assert.equal(active.length, 1);
  assert.equal(active[0].quantity, 42);
  assert.equal(active[0].expiry.getTime(), newExpiry.getTime());
  assert.equal(expired.length, 1);
  assert.equal(expired[0]._id, oldStock._id);
  assert.equal(expired[0].quantity, oldStock.quantity);
  assert.equal(expired[0].expiry.getTime(), oldStock.expiry.getTime());
  assert.equal(expired[0].quarantinedAt instanceof Date, true);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].type, "EXPIRE");
});

test("the expired stock filter retains quarantined lots alongside newly expired active stock", async () => {
  const activeRows = [{
    centreId: 3,
    medicineId: 101,
    centre: "Central Clinic",
    medicine: "Coartem",
    quantity: 2,
    minLevel: 1,
    expiry: new Date("2020-01-01T00:00:00.000Z"),
  }];
  const expiredRows = [{
    ...activeRows[0],
    quantity: 18,
    expiry: new Date("2019-01-01T00:00:00.000Z"),
  }];
  const database = {
    collection(name) {
      return {
        aggregate: () => ({
          toArray: async () => name === "expired_stock" ? expiredRows : activeRows,
        }),
      };
    },
  };

  const records = await app.listStockRecords(
    { _id: "admin-1", role: "system_admin" },
    "expired",
    "central",
    database,
  );

  assert.equal(records.length, 2);
  assert.equal(records.filter((record) => record.quarantined).length, 1);
  assert.equal(records.every((record) => record.flags.includes("EXPIRED")), true);
});

test("expired medicine tab lists only quarantined lots for the manager's centre", async () => {
  const expiry = new Date("2019-01-01T00:00:00.000Z");
  const quarantinedAt = new Date("2020-01-01T00:00:00.000Z");
  let pipeline;
  const database = {
    collection(name) {
      assert.equal(name, "expired_stock");
      return {
        aggregate(value) {
          pipeline = value;
          return {
            toArray: async () => [{
              centre: "Central Clinic",
              centreId: 3,
              medicine: "Coartem",
              medicineId: 101,
              quantity: 18,
              expiry,
              quarantinedAt,
            }],
          };
        },
      };
    },
  };

  const records = await app.listQuarantinedStock(
    { _id: "manager-1", role: "manager", healthCentreId: 3 },
    database,
  );

  assert.equal(pipeline.some((stage) => stage.$match?.centreId === 3), true);
  assert.equal(records.length, 1);
  assert.equal(records[0].medicine, "Coartem");
  assert.equal(records[0].quantity, 18);
  assert.equal(records[0].quarantined, true);
  assert.deepEqual(records[0].flags, ["EXPIRED"]);
  assert.equal(records[0].quarantinedAt.getTime(), quarantinedAt.getTime());
});

test("a medicine remains valid through its expiry calendar day", () => {
  const current = new Date();
  const expiresToday = new Date(Date.UTC(
    current.getUTCFullYear(),
    current.getUTCMonth(),
    current.getUTCDate(),
  ));
  const [record] = app.decorateStock([
    { medicine: "Today", quantity: 3, minLevel: 2, expiry: expiresToday },
  ]);
  assert.equal(record.flags.includes("EXPIRED"), false);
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
  assert.match(app.APP_HTML, /data-action="archive-entity"[^>]*>Delete<\/button>/);
  assert.match(app.APP_HTML, /data-action="archive-patient"[^>]*>Delete<\/button>/);
  assert.match(match[1], /action === "archive-entity"/);
  assert.match(app.APP_HTML, /data-page="expired-medicines"/);
  assert.match(app.APP_HTML, /id="page-expired-medicines"/);
  assert.match(match[1], /api\("expired-stock"\)/);
});

test("deleted-record restore button calls the archive restore API", () => {
  const match = app.APP_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "browser script should be present");
  assert.match(match[1], /action === "restore-archive"/);
  assert.match(
    match[1],
    /api\("archive\/" \+ encodeURIComponent\(id\) \+ "\/restore",\s*\{method:"POST",body:"\{\}"\}\)/,
  );
  assert.match(match[1], /await loadArchive\(\);\s*await refreshData\(\);/);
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
