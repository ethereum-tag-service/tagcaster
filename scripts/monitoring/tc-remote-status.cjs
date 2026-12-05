// Runs inside the processor machine (sent there by scripts/daily-check.mjs).
// Reads /health and the Tagcaster database with the machine's own DB_* settings
// and prints one line: "TC_STATUS <json>". Prints no secrets and no cast text.
//
// All ages are computed in SQL: tag_jobs.created_at has no time zone.

const { Client } = require("pg");

async function health() {
  try {
    const res = await fetch("http://localhost:9092/health", { signal: AbortSignal.timeout(5000) });
    const body = await res.json().catch(() => null);
    return {
      httpStatus: res.status,
      status: body?.status ?? null,
      submitterRunning: body?.batcher?.running ?? null,
      consecutiveFailures: body?.batcher?.consecutiveFailures ?? null,
      lastError: body?.batcher?.lastError ?? null,
    };
  } catch (err) {
    return { httpStatus: null, status: null, submitterRunning: null, error: String(err?.message ?? err) };
  }
}

async function main() {
  const db = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5434),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  await db.connect();
  try {
    const jobs = await db.query("SELECT status, COUNT(*)::int AS n FROM tag_jobs GROUP BY status");
    const requests = await db.query("SELECT status, COUNT(*)::int AS n FROM signed_requests GROUP BY status");
    const pending = await db.query(
      "SELECT COALESCE(MAX(EXTRACT(EPOCH FROM (NOW() - created_at))), 0)::int AS oldest FROM tag_jobs WHERE status = 'PENDING'",
    );
    const day = await db.query(
      `SELECT status, COUNT(*)::int AS n FROM tag_jobs
       WHERE updated_at > NOW() - INTERVAL '24 hours' AND status IN ('CONFIRMED', 'SKIPPED', 'FAILED_FINAL')
       GROUP BY status`,
    );
    const failed = await db.query(
      `SELECT cast_hash, LEFT(COALESCE(last_error, ''), 120) AS error FROM tag_jobs
       WHERE status = 'FAILED_FINAL' AND updated_at > NOW() - INTERVAL '24 hours'
       ORDER BY updated_at DESC LIMIT 5`,
    );
    const last = await db.query(
      `SELECT tx_hash, EXTRACT(EPOCH FROM (NOW() - updated_at))::int AS age FROM signed_requests
       WHERE status = 'CONFIRMED' ORDER BY updated_at DESC LIMIT 1`,
    );
    const byStatus = (rows) => Object.fromEntries(rows.map((r) => [r.status, r.n]));
    const status = {
      health: await health(),
      jobs: byStatus(jobs.rows),
      requests: byStatus(requests.rows),
      oldestPendingSeconds: pending.rows[0].oldest,
      last24h: byStatus(day.rows),
      recentFailures: failed.rows.map((r) => ({ castHash: r.cast_hash, error: r.error })),
      lastConfirmed: last.rows[0] ? { txHash: last.rows[0].tx_hash, ageSeconds: last.rows[0].age } : null,
    };
    console.log(`TC_STATUS ${JSON.stringify(status)}`);
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.log(`TC_STATUS ${JSON.stringify({ error: String(err?.message ?? err) })}`);
  process.exit(1);
});
