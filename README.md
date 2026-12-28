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
  "user": {
    "email": "person@example.com",
    "list": "product-updates"
  }
}
```

Returns `201 Created` with a randomly generated ID and relative unsubscribe link:

```json
{
  "id": "0bdac786-c77c-4c3a-a34b-32b92a84b685",
  "unsubscribeUrl": "/api/u/random-token",
  "consent": true
}
```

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
