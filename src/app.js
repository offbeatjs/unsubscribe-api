const crypto = require("node:crypto");
const express = require("express");
const { rateLimit } = require("express-rate-limit");

const MAX_LOOKUP_VALUES = 25;
const DEFAULT_SLUG_SIZE = 43;
const MIN_SLUG_SIZE = 3;
const MAX_SLUG_SIZE = 128;

function hashSlug(slug) {
  return crypto.createHash("sha256").update(slug).digest("hex");
}

function isValidSlug(slug) {
  return slug.length >= MIN_SLUG_SIZE &&
    slug.length <= MAX_SLUG_SIZE &&
    /^[A-Za-z0-9_-]+$/.test(slug);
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

function wantsJson(req) {
  if (req.query.format === "json") {
    return true;
  }
  if (req.query.format === "html") {
    return false;
  }
  return Boolean(req.accepts("json") && !req.accepts("html"));
}

function renderLinkResponse(req, res, statusCode, body, html) {
  if (wantsJson(req)) {
    return res.status(statusCode).json(body);
  }
  return res.status(statusCode).type("html").send(html);
}

function parseLookupQuery(req, allowMultiple) {
  if (req.originalUrl.length > 8192) {
    return { error: "Request URL is too long" };
  }

  const { key, value } = req.query;
  if (typeof key !== "string" || key.length === 0 || key.length > 128) {
    return { error: "key must be a non-empty string of at most 128 characters" };
  }

  const values = allowMultiple
    ? typeof value === "string" ? [value] : value
    : [value];
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.length > MAX_LOOKUP_VALUES ||
    values.some((entry) => typeof entry !== "string" || entry.length === 0 || entry.length > 512)
  ) {
    return {
      error: allowMultiple
        ? `Provide 1 to ${MAX_LOOKUP_VALUES} non-empty value parameters, each at most 512 characters`
        : "value must be a non-empty string of at most 512 characters",
    };
  }

  return { key, values: [...new Set(values)] };
}

function requireApiKey(apiKey) {
  return (req, res, next) => {
    const providedKey = req.get("x-api-key");
    const expected = Buffer.from(apiKey);
    const provided = Buffer.from(providedKey || "");

    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    next();
  };
}

function createApp({ db, apiKey }) {
  if (!db || typeof db.query !== "function") {
    throw new TypeError("A database client with a query method is required");
  }
  if (typeof apiKey !== "string" || Buffer.byteLength(apiKey) < 32) {
    throw new Error("API_KEY must contain at least 32 bytes");
  }

  const app = express();
  const apiKeyAuth = requireApiKey(apiKey);
  const apiRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => crypto.createHash("sha256").update(req.get("x-api-key")).digest("hex"),
    handler: (req, res, next, options) => {
      res.status(options.statusCode).json({ error: "Too many requests; try again later." });
    },
  });
  const consentLinkRateLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => hashSlug(req.params.slug),
    handler: (req, res, next, options) => {
      res.status(options.statusCode).json({ error: "Too many requests; try again later." });
    },
  });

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

  app.post("/api/create", apiKeyAuth, apiRateLimit, async (req, res) => {
    const user = req.body?.user;
    if (user === null || typeof user !== "object" || Array.isArray(user)) {
      return res.status(400).json({ error: "user must be a JSON object" });
    }

    const slugSize = Object.hasOwn(req.body, "size") ? req.body.size : DEFAULT_SLUG_SIZE;
    if (
      !Number.isInteger(slugSize) ||
      slugSize < MIN_SLUG_SIZE ||
      slugSize > MAX_SLUG_SIZE
    ) {
      return res.status(400).json({
        error: `size must be an integer between ${MIN_SLUG_SIZE} and ${MAX_SLUG_SIZE}`,
      });
    }

    let slug;
    let result;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      slug = crypto.randomBytes(slugSize).toString("base64url").slice(0, slugSize);
      try {
        result = await db.query(
          `INSERT INTO unsubscribe_links (slug_hash, user_data)
           VALUES ($1, $2)
           RETURNING id`,
          [hashSlug(slug), user],
        );
        break;
      } catch (error) {
        if (error.code !== "23505" || attempt === 4) {
          throw error;
        }
      }
    }

    return res.status(201).json({
      id: result.rows[0].id,
      unsubscribeUrl: `/api/u/${slug}`,
      slugSize,
      consent: true,
    });
  });

  async function lookupStates(key, values) {
    const filters = values.map((value) => JSON.stringify({ [key]: value }));
    const conditions = filters.map((_, index) => `user_data @> $${index + 2}::jsonb`).join(" OR ");
    const result = await db.query(
      `SELECT id, user_data ->> $1::text AS value, consent
       FROM unsubscribe_links
       WHERE ${conditions}
       ORDER BY id`,
      [key, ...filters],
    );

    const recordsByValue = new Map(values.map((value) => [value, []]));
    for (const row of result.rows) {
      recordsByValue.get(row.value)?.push({ id: row.id, consent: row.consent });
    }

    return recordsByValue;
  }

  app.get("/api/state", apiKeyAuth, apiRateLimit, async (req, res) => {
    const parsed = parseLookupQuery(req, false);
    if (parsed.error) {
      return res.status(parsed.error === "Request URL is too long" ? 414 : 400)
        .json({ error: parsed.error });
    }

    const recordsByValue = await lookupStates(parsed.key, parsed.values);
    return res.json({
      key: parsed.key,
      value: parsed.values[0],
      records: recordsByValue.get(parsed.values[0]),
    });
  });

  app.get("/api/states", apiKeyAuth, apiRateLimit, async (req, res) => {
    const parsed = parseLookupQuery(req, true);
    if (parsed.error) {
      return res.status(parsed.error === "Request URL is too long" ? 414 : 400)
        .json({ error: parsed.error });
    }

    const recordsByValue = await lookupStates(parsed.key, parsed.values);
    return res.json({
      key: parsed.key,
      results: parsed.values.map((value) => ({
        value,
        records: recordsByValue.get(value),
      })),
    });
  });

  app.get(["/api/u/:slug", "/api/s/:slug"], consentLinkRateLimit, async (req, res) => {
    if (!isValidSlug(req.params.slug)) {
      return renderLinkResponse(
        req,
        res,
        404,
        { error: "Link not found" },
        renderNotFoundPage(),
      );
    }

    const consent = req.path.startsWith("/api/s/");
    const result = await db.query(
      `SELECT id, consent
       FROM unsubscribe_links
       WHERE slug_hash = $1`,
      [hashSlug(req.params.slug)],
    );

    if (result.rowCount === 0) {
      return renderLinkResponse(
        req,
        res,
        404,
        { error: "Link not found" },
        renderNotFoundPage(),
      );
    }

    if (result.rows[0].consent === consent) {
      return renderLinkResponse(
        req,
        res,
        200,
        {
          state: "unchanged",
          id: result.rows[0].id,
          consent,
          requestedConsent: consent,
        },
        renderConsentPage(consent, req.params.slug),
      );
    }

    return renderLinkResponse(
      req,
      res,
      200,
      {
        state: "confirmation_required",
        id: result.rows[0].id,
        consent: result.rows[0].consent,
        requestedConsent: consent,
      },
      renderConfirmationPage(consent, req.params.slug),
    );
  });

  app.post(["/api/u/:slug", "/api/s/:slug"], consentLinkRateLimit, async (req, res) => {
    if (!isValidSlug(req.params.slug)) {
      return renderLinkResponse(
        req,
        res,
        404,
        { error: "Link not found" },
        renderNotFoundPage(),
      );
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
      return renderLinkResponse(
        req,
        res,
        404,
        { error: "Link not found" },
        renderNotFoundPage(),
      );
    }

    return renderLinkResponse(
      req,
      res,
      200,
      {
        state: "updated",
        id: result.rows[0].id,
        consent: result.rows[0].consent,
        requestedConsent: consent,
      },
      renderConsentPage(result.rows[0].consent, req.params.slug),
    );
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
