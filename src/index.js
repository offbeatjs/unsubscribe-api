require("dotenv").config();

const { Pool } = require("pg");
const { createApp } = require("./app");

const { DB_URL, API_KEY, PORT = "3000" } = process.env;
if (!DB_URL) {
  throw new Error("DB_URL is required");
}
if (!API_KEY) {
  throw new Error("API_KEY is required");
}

const port = Number(PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const pool = new Pool({
  connectionString: DB_URL,
  connectionTimeoutMillis: 5000,
});
pool.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool error:", error);
});

const app = createApp({ db: pool, apiKey: API_KEY });
const server = app.listen(port, () => {
  console.log(`Unsubscribe API listening on port ${port}`);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  const timeout = setTimeout(() => {
    console.error("Graceful shutdown timed out; closing active connections.");
    server.closeAllConnections();
  }, 10_000);
  timeout.unref();

  server.close(async (error) => {
    clearTimeout(timeout);
    if (error) {
      console.error("Failed to close HTTP server:", error);
      process.exitCode = 1;
    }

    try {
      await pool.end();
    } catch (poolError) {
      console.error("Failed to close database pool:", poolError);
      process.exitCode = 1;
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
