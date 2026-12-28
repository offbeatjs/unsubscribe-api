const crypto = require("node:crypto");
const express = require("express");

function hashSlug(slug) {
  return crypto.createHash("sha256").update(slug).digest("hex");
}

function isValidSlug(slug) {
  return /^[A-Za-z0-9_-]{43}$/.test(slug);
}

function renderPage(title, message, actions = "") {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <style>
      body { align-items: center; background: #f4f6f8; color: #17212b; display: flex; font: 16px/1.5 system-ui, sans-serif; justify-content: center; margin: 0; min-height: 100vh; }
      main { background: white; border-radius: 12px; box-shadow: 0 8px 32px #17212b14; margin: 24px; max-width: 440px; padding: 32px; text-align: center; }
      h1 { font-size: 1.5rem; margin: 0 0 12px; }
      p { color: #4c5966; }
      a { color: #155eef; }
      button { background: #155eef; border: 0; border-radius: 6px; color: white; cursor: pointer; font: inherit; padding: 10px 16px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <p>${message}</p>
      ${actions}
    </main>
  </body>
</html>`;
}

function renderConfirmationPage(consent, slug) {
  const action = consent ? "resubscribe" : "unsubscribe";
  const title = consent ? "Resubscribe?" : "Unsubscribe?";
  const message = consent
    ? "Confirm if you'd like to receive these messages again."
    : "Confirm to stop receiving these messages.";
  const button = consent ? "Confirm resubscription" : "Confirm unsubscribe";

  return renderPage(
    title,
    message,
    `<form method="post" action="/api/${action === "resubscribe" ? "s" : "u"}/${slug}"><button type="submit">${button}</button></form>`,
  );
}

function renderConsentPage(consent, slug) {
  const title = consent ? "You're subscribed" : "You're unsubscribed";
  const message = consent
    ? "Your consent has been restored."
    : "You won't receive further messages.";
  const alternateAction = consent ? "Unsubscribe" : "Resubscribe";
  const alternatePath = consent ? "u" : "s";

  return renderPage(
    title,
    message,
    `<p><a href="/api/${alternatePath}/${slug}">${alternateAction}</a></p>`,
  );
}

function renderNotFoundPage() {
  return renderPage("Link not found", "This consent link is invalid or has expired.");
}

function createApp({ db, apiKey }) {
  if (!db || typeof db.query !== "function") {
    throw new TypeError("A database client with a query method is required");
  }
  if (typeof apiKey !== "string" || Buffer.byteLength(apiKey) < 32) {
    throw new Error("API_KEY must contain at least 32 bytes");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
    next();
  });
  app.use(express.json({ limit: "32kb" }));

  app.get("/api/health", async (req, res) => {
    try {
      await db.query("SELECT 1");
      return res.json({ status: "ok" });
    } catch (error) {
      console.error("Health check failed:", error);
      return res.status(503).json({ status: "unavailable" });
    }
  });

  app.post("/api/create", (req, res, next) => {
    const providedKey = req.get("x-api-key");
    const expected = Buffer.from(apiKey);
    const provided = Buffer.from(providedKey || "");

    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    next();
  }, async (req, res) => {
    const user = req.body?.user;
    if (user === null || typeof user !== "object" || Array.isArray(user)) {
      return res.status(400).json({ error: "user must be a JSON object" });
    }

    const slug = crypto.randomBytes(32).toString("base64url");
    const result = await db.query(
      `INSERT INTO unsubscribe_links (slug_hash, user_data)
       VALUES ($1, $2)
       RETURNING id`,
      [hashSlug(slug), user],
    );

    return res.status(201).json({
      id: result.rows[0].id,
      unsubscribeUrl: `/api/u/${slug}`,
      consent: true,
    });
  });

  app.get(["/api/u/:slug", "/api/s/:slug"], async (req, res) => {
    if (!isValidSlug(req.params.slug)) {
      return res.status(404).type("html").send(renderNotFoundPage());
    }

    const consent = req.path.startsWith("/api/s/");
    const result = await db.query(
      `SELECT id, consent
       FROM unsubscribe_links
       WHERE slug_hash = $1`,
      [hashSlug(req.params.slug)],
    );

    if (result.rowCount === 0) {
      return res.status(404).type("html").send(renderNotFoundPage());
    }

    if (result.rows[0].consent === consent) {
      return res.type("html").send(renderConsentPage(consent, req.params.slug));
    }

    return res.type("html").send(renderConfirmationPage(consent, req.params.slug));
  });

  app.post(["/api/u/:slug", "/api/s/:slug"], async (req, res) => {
    if (!isValidSlug(req.params.slug)) {
      return res.status(404).type("html").send(renderNotFoundPage());
    }

    const consent = req.path.startsWith("/api/s/");
    const result = await db.query(
      `UPDATE unsubscribe_links
       SET consent = $2, updated_at = now()
       WHERE slug_hash = $1
       RETURNING id, consent`,
      [hashSlug(req.params.slug), consent],
    );

    if (result.rowCount === 0) {
      return res.status(404).type("html").send(renderNotFoundPage());
    }

    return res.type("html").send(renderConsentPage(result.rows[0].consent, req.params.slug));
  });

  app.use((error, req, res, next) => {
    console.error("Request failed:", error);
    if (res.headersSent) {
      return next(error);
    }

    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500
      ? error.status
      : 500;
    const message = status === 413
      ? "Request body too large"
      : status === 400
        ? "Invalid request body"
        : status < 500
          ? "Invalid request"
          : "Internal server error";
    return res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp };
