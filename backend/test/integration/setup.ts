/**
 * Runs before each integration test file, ahead of any src import, so the
 * env is final before src/config.ts snapshots it.
 *
 * Defaults target the dev compose stack from the repo root
 * (`docker compose up -d postgres redis`), with Redis pointed at logical DB 1
 * so game state never collides with a dev server on DB 0. Override
 * DATABASE_URL / REDIS_URL to point elsewhere.
 *
 * Fails fast with a clear message when either service is unreachable.
 */
import pg from "pg";
import { createClient } from "redis";

process.env.NODE_ENV ??= "test";
process.env.LOG_LEVEL ??= "fatal";
process.env.DATABASE_URL ??= "postgres://metaverse:metaverse@localhost:5432/metaverse";
process.env.REDIS_URL ??= "redis://localhost:6379/1";
process.env.JWT_SECRET ??= "integration-test-jwt-secret-0123456789abcdef";
process.env.LIVEKIT_URL ??= "ws://localhost:7880";
process.env.LIVEKIT_API_KEY ??= "devkey";
process.env.LIVEKIT_API_SECRET ??= "local-development-livekit-secret-change-me";
// Shrink socket timings so timeout/grace paths are testable in milliseconds.
process.env.JOIN_TIMEOUT_MS ??= "500";
process.env.LEAVE_GRACE_MS ??= "400";
process.env.MEETING_COUNTDOWN_MS ??= "300";
// Long enough that a knock→approve round trip never races the timeout, short
// enough that the knock→timeout path resolves within a test's patience.
process.env.KNOCK_TIMEOUT_MS ??= "1000";
// Reload reclaim window: long enough to walk back to the door in a test, short
// enough that a test's lingering reclaim timer never outlives the suite.
process.env.ROOM_RECLAIM_MS ??= "3000";
// Moderator allowlist (PRD 25.14): a fixed operator uuid the moderation suite
// creates a user with. Set here (before src/config.ts snapshots the env) so the
// config singleton carries it. Non-moderator suites simply never use this id.
process.env.MODERATOR_USER_IDS ??= "0abc0abc-0abc-4abc-8abc-0abc0abc0abc";

const failure = (service: string, url: string, hint: string) =>
  `Integration tests require ${service} at ${url} but it is unreachable. ` +
  `Start the dev services with \`docker compose up -d postgres redis\` from the repo root ` +
  `(then \`npm run db:migrate && npm run db:seed\` once), or point ${hint} at a running instance.`;

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;

const pgClient = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3_000 });
try {
  await pgClient.connect();
  await pgClient.query("SELECT 1");
} catch (error) {
  throw new Error(`${failure("PostgreSQL", databaseUrl, "DATABASE_URL")} (${String(error)})`, {
    cause: error,
  });
} finally {
  await pgClient.end().catch(() => undefined);
}

const redisProbe = createClient({ url: redisUrl, socket: { connectTimeout: 3_000, reconnectStrategy: false } });
redisProbe.on("error", () => undefined);
try {
  await redisProbe.connect();
  await redisProbe.ping();
} catch (error) {
  throw new Error(`${failure("Redis", redisUrl, "REDIS_URL")} (${String(error)})`, {
    cause: error,
  });
} finally {
  if (redisProbe.isOpen) await redisProbe.quit().catch(() => undefined);
}
