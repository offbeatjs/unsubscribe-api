const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { after, before, test } = require("node:test");
const { once } = require("node:events");
const { createApp } = require("../src/app");

const API_KEY = "test-api-key-012345678901234567890123456789";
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

    if (sql.includes("user_data ->>")) {
      const key = values[0];
      const requestedValues = values.slice(1).map((filter) => JSON.parse(filter)[key]);
      const rows = [...records.values()]
        .filter((record) => requestedValues.includes(record.user[key]))
        .map((record) => ({
          id: record.id,
          value: record.user[key],
          consent: record.consent,
        }));
      return { rows, rowCount: rows.length };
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
  server = createApp({ db, apiKey: API_KEY }).listen(0, "127.0.0.1");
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
      "x-api-key": API_KEY,
    },
    body: JSON.stringify({ user }),
  });
  const payload = await response.json();

  assert.equal(response.status, 201);
  assert.match(payload.unsubscribeUrl, /^\/api\/u\/[A-Za-z0-9_-]{43}$/);
  assert.equal(payload.slugSize, 43);
  assert.equal(payload.consent, true);

  const hash = crypto.createHash("sha256").update(payload.unsubscribeUrl.split("/").at(-1)).digest("hex");
  assert.deepEqual(records.get(hash).user, user);
});

test("creation accepts configured slug sizes and rejects out-of-range values", async () => {
  const headers = {
    "content-type": "application/json",
    "x-api-key": API_KEY,
  };
  const response = await fetch(`${baseUrl}/api/create`, {
    method: "POST",
    headers,
    body: JSON.stringify({ user: { email: "short-slug@example.com" }, size: 3 }),
  });
  const payload = await response.json();
  const slug = payload.unsubscribeUrl.split("/").at(-1);

  assert.equal(response.status, 201);
  assert.equal(payload.slugSize, 3);
  assert.match(slug, /^[A-Za-z0-9_-]{3}$/);

  const link = await fetch(`${baseUrl}${payload.unsubscribeUrl}`);
  assert.equal(link.status, 200);
  assert.match(await link.text(), /Unsubscribe\?/);

  for (const size of [2, 129, 3.5, "12", null]) {
    const invalid = await fetch(`${baseUrl}/api/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ user: { email: "invalid-size@example.com" }, size }),
    });
    assert.equal(invalid.status, 400, `size=${JSON.stringify(size)} should fail`);
  }
});

test("unsubscribe and resubscribe links update consent", async () => {
  const create = await fetch(`${baseUrl}/api/create`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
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

  const jsonStatus = await fetch(`${baseUrl}${unsubscribeUrl}?format=json`);
  assert.match(jsonStatus.headers.get("content-type"), /application\/json/);
  assert.deepEqual(await jsonStatus.json(), {
    state: "unchanged",
    id: records.get(hash).id,
    consent: false,
    requestedConsent: false,
  });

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

test("state lookup supports one and multiple string values", async () => {
  const created = [];
  for (const email of ["lookup-a@example.com", "lookup-a@example.com", "lookup-b@example.com"]) {
    const response = await fetch(`${baseUrl}/api/create`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": API_KEY },
      body: JSON.stringify({ user: { email } }),
    });
    created.push(await response.json());
  }

  const unauthorized = await fetch(
    `${baseUrl}/api/state?key=email&value=lookup-a%40example.com`,
  );
  assert.equal(unauthorized.status, 401);

  const headers = { "x-api-key": API_KEY };
  const single = await fetch(
    `${baseUrl}/api/state?key=email&value=lookup-a%40example.com`,
    { headers },
  );
  assert.equal(single.status, 200);
  const singleBody = await single.json();
  assert.equal(singleBody.records.length, 2);
  assert.ok(singleBody.records.every((record) => record.consent === true));

  const batchUrl = new URL("/api/states", baseUrl);
  batchUrl.searchParams.append("key", "email");
  batchUrl.searchParams.append("value", "lookup-a@example.com");
  batchUrl.searchParams.append("value", "lookup-b@example.com");
  const batch = await fetch(batchUrl, { headers });
  assert.equal(batch.status, 200);
  const batchBody = await batch.json();
  assert.deepEqual(batchBody.results.map((result) => result.records.length), [2, 1]);

  await fetch(`${baseUrl}${created[0].unsubscribeUrl}`, { method: "POST" });
  const updated = await fetch(
    `${baseUrl}/api/state?key=email&value=lookup-a%40example.com`,
    { headers },
  );
  const updatedBody = await updated.json();
  assert.ok(updatedBody.records.some((record) => record.consent === false));
});

test("state lookup validates batch size and is rate limited", async () => {
  const tooManyValues = new URL("/api/states", baseUrl);
  tooManyValues.searchParams.append("key", "email");
  for (let index = 0; index < 26; index += 1) {
    tooManyValues.searchParams.append("value", `user-${index}@example.com`);
  }
  const invalidBatch = await fetch(tooManyValues, {
    headers: { "x-api-key": API_KEY },
  });
  assert.equal(invalidBatch.status, 400);

  const requests = await Promise.all(
    Array.from({ length: 70 }, () => fetch(
      `${baseUrl}/api/state?key=email&value=rate-test%40example.com`,
      { headers: { "x-api-key": API_KEY } },
    ).then(async (response) => {
      const body = await response.json();
      return { status: response.status, body };
    })),
  );
  const throttled = requests.find((response) => response.status === 429);
  assert.ok(throttled);
  assert.match(throttled.body.error, /Too many requests/);
});
