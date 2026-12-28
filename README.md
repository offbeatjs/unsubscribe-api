# Unsubscribe API

A small Node.js, Express, and PostgreSQL API for creating consent links.

## Setup

1. Copy `.env.example` to `.env` and set `DB_URL` and a random `API_KEY` of at least 32 bytes.
2. Install dependencies with `npm install`.
3. Apply the PostgreSQL schema with `npm run db:migrate`.
4. Start the API with `npm start`.

The service listens on port `3000` by default. Set `PORT` to change it.

## Endpoints

### `POST /api/create`

Requires the `x-api-key` header. Send a JSON object with dynamic user data:

```json
{
  "size": 43,
  "user": {
    "email": "person@example.com",
    "list": "product-updates"
  }
}
```

`size` is optional and defaults to `43`. It sets the exact slug length and must be an integer from `3` to `128`. For example, `"size": 12` generates a 12-character slug. Slugs of only a few characters are easy to guess and collide more often; use the default or a longer size for real links.

Returns `201 Created` with a randomly generated ID, the slug size, and relative unsubscribe link:

```json
{
  "id": "0bdac786-c77c-4c3a-a34b-32b92a84b685",
  "unsubscribeUrl": "/api/u/randomly-generated-token",
  "slugSize": 43,
  "consent": true
}
```

### JSON responses for consent links

The consent pages return HTML by default. To receive JSON instead, request the link with `?format=json` or send the `Accept: application/json` header. A `GET` reports whether confirmation is required without changing consent; a `POST` returns the updated state.

For example, `GET /api/u/:slug?format=json` can return:

```json
{
  "state": "confirmation_required",
  "id": "0bdac786-c77c-4c3a-a34b-32b92a84b685",
  "consent": true,
  "requestedConsent": false
}
```

### `GET /api/state`

Look up every record whose top-level `user` field exactly matches one string value:

```text
GET /api/state?key=email&value=person%40example.com
x-api-key: <your API key>
```

Returns JSON with the matching record IDs and consent states:

```json
{
  "key": "email",
  "value": "person@example.com",
  "records": [
    { "id": "0bdac786-c77c-4c3a-a34b-32b92a84b685", "consent": true }
  ]
}
```

An empty `records` array means no matching record was found.

### `GET /api/states`

Look up multiple values for the same top-level `user` field by repeating `value`:

```text
GET /api/states?key=email&value=one%40example.com&value=two%40example.com
x-api-key: <your API key>
```

Returns one result per distinct requested value, each containing all matching IDs and consent states. Both lookup endpoints require `x-api-key`, support exact string-valued fields, and are limited to 25 values per batch.

Requests using the API key are limited to 60 per minute; consent-link requests are limited to 60 per minute per slug. Limits use in-memory storage, so they reset on restart and apply separately to each app instance. If you scale to multiple instances, configure a shared rate-limit store. Lookup values are in the URL, so avoid putting sensitive values there when possible; proxies may log request URLs.

### `GET /api/u/:slug`

Displays an unsubscribe confirmation page. The GET request does not change consent, which avoids email security scanners unsubscribing recipients automatically.

### `POST /api/u/:slug`

Confirms the unsubscribe and sets consent to `false`.

### `GET /api/s/:slug`

Displays a resubscribe confirmation page.

### `POST /api/s/:slug`

Confirms the resubscribe and sets consent to `true`.

### `GET /api/health`

Returns `200` when the API can reach PostgreSQL and `503` otherwise.

The create endpoint is API-key protected. The unsubscribe and resubscribe links are bearer links, so recipients can use them without an API key; keep each link private. Slugs are stored as SHA-256 hashes in the database.

Unknown or malformed links return `404`. Requests to create a link with a missing or non-object `user` value return `400`.

Run the test suite with `npm test`.

## Deploying on Render

The included `render.yaml` Blueprint defines a Node.js web service and a Render Postgres database. In Render, create a new Blueprint from this repository and apply it. Render wires `DB_URL` to the database's internal connection string and generates an `API_KEY`.

The service applies the schema when it starts. The included free-tier settings are suitable for demos only: Render's free Postgres expires 30 days after creation, and the free web service spins down after inactivity. Use paid plans for production traffic and durable data.
