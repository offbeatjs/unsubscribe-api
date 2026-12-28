const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { after, before, test } = require("node:test");
const { once } = require("node:events");
const { createApp } = require("../src/app");

const records = new Map();
const db = {
  async query(sql, values) {
    if (sql === "SELECT 1") {
      return { rows: [{ "?column?": 1 }], rowCount: 1 };
    }

    if (sql.includes("INSERT INTO unsubscribe_links")) {
      const id = crypto.randomUUID();
      records.set(values[0], { id, user: values[1], consent: true });
      return { rows: [{ id }], rowCount: 1 };
    }

    if (sql.includes("SELECT id, consent")) {
      const record = records.get(values[0]);
      return record
        ? { rows: [{ id: record.id, consent: record.consent }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (sql.includes("UPDATE unsubscribe_links")) {
      const record = records.get(values[0]);
      if (!record) {
        return { rows: [], rowCount: 0 };
      }

      record.consent = values[1];
      return { rows: [{ id: record.id, consent: record.consent }], rowCount: 1 };
    }

    throw new Error("Unexpected database query");
  },
};

let server;
let baseUrl;

before(async () => {
  server = createApp({ db, apiKey: "test-api-key-012345678901234567890123456789" }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test("creation requires the API key and stores dynamic user data", async () => {
  const unauthorized = await fetch(`${baseUrl}/api/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ user: { email: "person@example.com" } }),
  });
  assert.equal(unauthorized.status, 401);

  const user = { email: "person@example.com", attributes: { list: "news" }, custom: 7 };
  const response = await fetch(`${baseUrl}/api/create`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": "test-api-key-012345678901234567890123456789",
    },
    body: JSON.stringify({ user }),
  });
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.match(payload.unsubscribeUrl, /^\/api\/u\/[A-Za-z0-9_-]{43}$/);
  assert.equal(payload.consent, true);

  const hash = crypto.createHash("sha256").update(payload.unsubscribeUrl.split("/").at(-1)).digest("hex");
  assert.deepEqual(records.get(hash).user, user);
});

test("unsubscribe and resubscribe links update consent", async () => {
  const create = await fetch(`${baseUrl}/api/create`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": "test-api-key-012345678901234567890123456789",
    },
    body: JSON.stringify({ user: { email: "person@example.com" } }),
  });
  const { unsubscribeUrl } = await create.json();
  const slug = unsubscribeUrl.split("/").at(-1);
  const hash = crypto.createHash("sha256").update(slug).digest("hex");

  const unsubscribe = await fetch(`${baseUrl}${unsubscribeUrl}`);
  assert.equal(unsubscribe.status, 200);
  assert.match(unsubscribe.headers.get("content-type"), /text\/html/);
  const unsubscribePage = await unsubscribe.text();
  assert.match(unsubscribePage, /Unsubscribe\?/);
  assert.match(unsubscribePage, new RegExp(`<form method="post" action="/api/u/${slug}">`));
  assert.equal(records.get(hash).consent, true);

  const unsubscribeConfirmed = await fetch(`${baseUrl}${unsubscribeUrl}`, { method: "POST" });
  assert.equal(unsubscribeConfirmed.status, 200);
  assert.match(await unsubscribeConfirmed.text(), /You're unsubscribed/);
  assert.equal(records.get(hash).consent, false);

  const resubscribe = await fetch(`${baseUrl}/api/s/${slug}`);
  assert.equal(resubscribe.status, 200);
  assert.match(resubscribe.headers.get("content-type"), /text\/html/);
  const resubscribePage = await resubscribe.text();
  assert.match(resubscribePage, /Resubscribe\?/);
  assert.match(resubscribePage, new RegExp(`<form method="post" action="/api/s/${slug}">`));
  assert.equal(records.get(hash).consent, false);

  const resubscribeConfirmed = await fetch(`${baseUrl}/api/s/${slug}`, { method: "POST" });
  assert.equal(resubscribeConfirmed.status, 200);
  assert.match(await resubscribeConfirmed.text(), /You're subscribed/);
  assert.equal(records.get(hash).consent, true);
});

test("unknown and malformed slugs return 404", async () => {
  const unknown = await fetch(`${baseUrl}/api/u/${"a".repeat(43)}`);
  assert.equal(unknown.status, 404);
  assert.match(unknown.headers.get("content-type"), /text\/html/);
  assert.match(await unknown.text(), /Link not found/);

  const malformed = await fetch(`${baseUrl}/api/s/not-a-valid-slug`);
  assert.equal(malformed.status, 404);

  const oldPath = await fetch(`${baseUrl}/u/not-a-valid-slug`);
  assert.equal(oldPath.status, 404);
});

test("health check verifies database connectivity", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});
