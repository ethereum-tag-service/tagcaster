/**
 * PostgresSubmitterStore SQL against a real Postgres. Opt-in: runs with
 * TAGCASTER_FORK_TEST=1 (scripts/fork-test.sh provides the database).
 */

import { sql } from "drizzle-orm";
import type { Hex } from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const RUN = process.env.TAGCASTER_FORK_TEST === "1";

describe.skipIf(!RUN)("PostgresSubmitterStore (real Postgres)", () => {
  let mods: {
    db: typeof import("../../db/index.js");
    store: InstanceType<typeof import("../store.js").PostgresSubmitterStore>;
    tagStore: InstanceType<typeof import("../../stores/PostgresTagJobStore.js").PostgresTagJobStore>;
  };
  const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

  beforeAll(async () => {
    const db = await import("../../db/index.js");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    await migrate(db.getDb(), { migrationsFolder: "drizzle/migrations" });
    const { PostgresSubmitterStore } = await import("../store.js");
    const { PostgresTagJobStore } = await import("../../stores/PostgresTagJobStore.js");
    mods = { db, store: new PostgresSubmitterStore(), tagStore: new PostgresTagJobStore() };
  });

  afterAll(async () => {
    if (!mods) return;
    // Leave the shared database as found: the fork test counts tag_jobs rows.
    await mods.db.getDb().execute(sql`DELETE FROM tag_jobs WHERE job_id LIKE 'st-%'`);
    await mods.db.getDb().execute(sql`DELETE FROM signed_requests WHERE client_request_id LIKE 'st-%'`);
    await mods.db.closeDatabase();
  });

  beforeEach(async () => {
    await mods.db.getDb().execute(sql`DELETE FROM tag_jobs WHERE job_id LIKE 'st-%'`);
    await mods.db.getDb().execute(sql`DELETE FROM signed_requests WHERE client_request_id LIKE 'st-%'`);
  });

  async function addJob(id: string) {
    await mods.tagStore.enqueue({
      jobId: id,
      castHash: id,
      fid: 1,
      targetURI: `https://warpcast.com/~/conversations/0x${id}`,
      recordType: "discovery",
      tags: ["#a"],
      tagCount: 1,
    });
  }
  async function setRow(id: string, fields: { status?: string; batchId?: string | null; ageSeconds?: number }) {
    const age = fields.ageSeconds ?? 0;
    await mods.db.getDb().execute(sql`
      UPDATE tag_jobs SET
        status = COALESCE(${fields.status ?? null}, status),
        batch_id = ${fields.batchId ?? null},
        updated_at = NOW() - make_interval(secs => ${age}),
        created_at = NOW() - make_interval(secs => ${age})
      WHERE job_id = ${id}
    `);
  }
  async function row(id: string) {
    const r = await mods.db.getDb().execute(sql`SELECT status, batch_id, tx_hash FROM tag_jobs WHERE job_id = ${id}`);
    return r.rows[0] as { status: string; batch_id: string | null; tx_hash: string | null };
  }
  async function addRequest(h: Hex, jobIds: string[], status: string) {
    await mods.db.getDb().execute(sql`
      INSERT INTO signed_requests (request_hash, client_request_id, channel, tagger, job_ids, request, payload, signature, deadline, status)
      VALUES (${h}, ${`st-${h}`}, '0x1', '0x2', ${JSON.stringify(jobIds)}::jsonb, '{}'::jsonb, '{}'::jsonb, '0x', 0, ${status})
    `);
  }

  it("fix 1: releaseOrphanedClaims releases only old 'claim:%' PENDING jobs", async () => {
    for (const id of ["st-old", "st-fresh", "st-req"]) await addJob(id);
    await setRow("st-old", { batchId: "claim:dead", ageSeconds: 1200 });
    await setRow("st-fresh", { batchId: "claim:live", ageSeconds: 5 });
    await setRow("st-req", { batchId: hash(1), ageSeconds: 1200 });

    expect(await mods.store.releaseOrphanedClaims(600)).toBe(1);
    expect((await row("st-old")).batch_id).toBeNull();
    expect((await row("st-fresh")).batch_id).toBe("claim:live");
    expect((await row("st-req")).batch_id).toBe(hash(1));
  });

  it("fix 2: deadLetterStale spares open-request jobs, live claims and unclaimed PENDING jobs", async () => {
    const day = 2 * 86400;
    for (const id of ["st-open", "st-unclaimed", "st-claim", "st-legacy", "st-done"]) await addJob(id);
    await addRequest(hash(2), ["st-open"], "BROADCAST");
    await addRequest(hash(3), ["st-done"], "EXPIRED");
    await setRow("st-open", { status: "SUBMITTED", batchId: hash(2), ageSeconds: day });
    await setRow("st-unclaimed", { ageSeconds: day }); // paused for 2 days
    await setRow("st-claim", { batchId: "claim:x", ageSeconds: day });
    await setRow("st-legacy", { status: "SUBMITTED", batchId: "legacy-batch-uuid", ageSeconds: day });
    await setRow("st-done", { status: "SUBMITTED", batchId: hash(3), ageSeconds: day });

    const n = await mods.store.deadLetterStale(86400);
    expect((await row("st-open")).status).toBe("SUBMITTED");
    expect((await row("st-unclaimed")).status).toBe("PENDING");
    expect((await row("st-claim")).status).toBe("PENDING");
    expect((await row("st-legacy")).status).toBe("FAILED_FINAL");
    expect((await row("st-done")).status).toBe("FAILED_FINAL");
    expect(n).toBeGreaterThanOrEqual(2);
  });

  it("round 3: deferResolve only bumps the claim order; it is not an attempt", async () => {
    for (const id of ["st-r1", "st-r2"]) await addJob(id);
    await setRow("st-r1", { ageSeconds: 100 }); // oldest
    await setRow("st-r2", { ageSeconds: 50 });
    // Claim order is global: keep any other PENDING rows in this database out of the way.
    await mods.db
      .getDb()
      .execute(sql`UPDATE tag_jobs SET batch_id = 'other' WHERE status = 'PENDING' AND batch_id IS NULL AND job_id NOT LIKE 'st-r%'`);

    for (let i = 0; i < 30; i++) await mods.store.deferResolve("st-r1");
    const claimed = await mods.store.claimJobs(1, "claim:t1");
    expect(claimed.map((j) => j.jobId)).toEqual(["st-r2"]); // st-r1 was bumped behind st-r2
    await mods.store.releaseClaim("claim:t1");
    const r = await mods.db.getDb().execute(sql`SELECT status, resolve_attempts, resolve_failed_at FROM tag_jobs WHERE job_id = 'st-r1'`);
    expect(r.rows[0]).toMatchObject({ status: "PENDING", resolve_attempts: 0, resolve_failed_at: null });
  });

  it("round 3: noteResolveNotFound fails only once the first not_found is failAfterSeconds old", async () => {
    await addJob("st-n1");
    for (let i = 0; i < 30; i++) expect(await mods.store.noteResolveNotFound("st-n1", "no address", 86400)).toBe(false);
    let r = await mods.db.getDb().execute(sql`SELECT status, resolve_attempts FROM tag_jobs WHERE job_id = 'st-n1'`);
    expect(r.rows[0]).toMatchObject({ status: "PENDING", resolve_attempts: 30 });

    // First not_found 24h + 1s ago.
    await mods.db.getDb().execute(sql`UPDATE tag_jobs SET resolve_failed_at = NOW() - interval '86401 seconds' WHERE job_id = 'st-n1'`);
    expect(await mods.store.noteResolveNotFound("st-n1", "no address", 86400)).toBe(true);
    r = await mods.db.getDb().execute(sql`SELECT status, last_error FROM tag_jobs WHERE job_id = 'st-n1'`);
    expect(r.rows[0]).toMatchObject({ status: "FAILED_FINAL" });
    expect((r.rows[0] as { last_error: string }).last_error).toMatch(/failed for 24h: no address/);
  });

  describe("tagcaster-mau: deferral and skip", () => {
    const state = async (id: string) => {
      const r = await mods.db.getDb().execute(sql`
        SELECT status, batch_id, attempt_count, last_error, resolve_attempts,
               EXTRACT(EPOCH FROM (not_before - NOW()))::float AS wait
        FROM tag_jobs WHERE job_id = ${id}
      `);
      return r.rows[0] as {
        status: string;
        batch_id: string | null;
        attempt_count: number;
        last_error: string | null;
        resolve_attempts: number;
        wait: number | null;
      };
    };
    /** Claim order is global: keep any other PENDING rows in this database out of the way. */
    const isolate = () =>
      mods.db
        .getDb()
        .execute(sql`UPDATE tag_jobs SET batch_id = 'other' WHERE status = 'PENDING' AND batch_id IS NULL AND job_id NOT LIKE 'st-m%'`);

    it("deferJob releases the job with not_before in the future and no penalty; claimJobs passes over it", async () => {
      for (const id of ["st-m1", "st-m2", "st-m3"]) await addJob(id);
      await setRow("st-m1", { ageSeconds: 30 }); // first in claim order
      await setRow("st-m2", { ageSeconds: 20 });
      await setRow("st-m3", { ageSeconds: 10 });
      await isolate();

      const first = await mods.store.claimJobs(2, "claim:m1");
      expect(first.map((j) => j.jobId)).toEqual(["st-m1", "st-m2"]);
      expect(await mods.store.deferJob("st-m1", "claim:m1", 60)).toBe(true);
      expect(await mods.store.releaseClaim("claim:m1")).toBe(1); // only st-m2 was still claimed

      const deferred = await state("st-m1");
      expect(deferred).toMatchObject({
        status: "PENDING",
        batch_id: null,
        attempt_count: 0,
        last_error: null,
        resolve_attempts: 0,
      });
      expect(deferred.wait).toBeGreaterThan(55);
      expect(deferred.wait).toBeLessThanOrEqual(60);

      // The deferred job takes no slot: a limit of 2 reaches st-m3.
      const second = await mods.store.claimJobs(2, "claim:m2");
      expect(second.map((j) => j.jobId).sort()).toEqual(["st-m2", "st-m3"]);
      await mods.store.releaseClaim("claim:m2");

      // Nothing else to claim while st-m1 waits, however often the submitter polls.
      await mods.db.getDb().execute(sql`UPDATE tag_jobs SET batch_id = 'other' WHERE job_id IN ('st-m2', 'st-m3')`);
      for (let i = 0; i < 3; i++) expect(await mods.store.claimJobs(10, `claim:poll${i}`)).toEqual([]);
    });

    describe("job age is measured in SQL, whatever TZ the process runs in", () => {
      const originalTz = process.env.TZ;
      afterEach(() => {
        // Node re-reads TZ when it is assigned; restore the zone the suite started in.
        if (originalTz === undefined) delete process.env.TZ;
        else process.env.TZ = originalTz;
      });

      for (const zone of ["Europe/Berlin", "America/Los_Angeles", "Asia/Kolkata"]) {
        it(`TZ=${zone}: a fresh job is about 0 s old and an aged job reports its age`, async () => {
          process.env.TZ = zone;
          // The process really is off UTC, so a zone-less timestamp parsed here would be hours off.
          expect(new Date().getTimezoneOffset()).not.toBe(0);

          for (const id of ["st-m1", "st-m2"]) await addJob(id);
          await setRow("st-m2", { ageSeconds: 300 });
          await isolate();

          const claimed = await mods.store.claimJobs(10, "claim:tz");
          const fresh = claimed.find((j) => j.jobId === "st-m1")!;
          const aged = claimed.find((j) => j.jobId === "st-m2")!;
          expect(fresh.ageSeconds).toBeGreaterThanOrEqual(0);
          expect(fresh.ageSeconds).toBeLessThan(10);
          expect(aged.ageSeconds).toBeGreaterThanOrEqual(300);
          expect(aged.ageSeconds).toBeLessThan(310);
          await mods.store.releaseClaim("claim:tz");
        });
      }
    });

    it("markVisibilityPassed is kept across release and reclaim, and touches only PENDING jobs under that claim", async () => {
      for (const id of ["st-m1", "st-m2", "st-m3"]) await addJob(id);
      await isolate();
      await setRow("st-m3", { batchId: "claim:someone-else" });

      const first = await mods.store.claimJobs(10, "claim:v1");
      expect(first.map((j) => [j.jobId, j.visibilityPassed]).sort()).toEqual([
        ["st-m1", false],
        ["st-m2", false],
      ]);
      expect(await mods.store.markVisibilityPassed([], "claim:v1")).toBe(0);
      expect(await mods.store.markVisibilityPassed(["st-m1", "st-m3"], "claim:v1")).toBe(1); // st-m3 is not ours
      await mods.store.releaseClaim("claim:v1");

      const second = await mods.store.claimJobs(10, "claim:v2");
      expect(second.map((j) => [j.jobId, j.visibilityPassed]).sort()).toEqual([
        ["st-m1", true],
        ["st-m2", false],
      ]);
      await mods.store.releaseClaim("claim:v2");

      const r = await mods.db
        .getDb()
        .execute(sql`SELECT job_id, visibility_passed_at IS NOT NULL AS passed, status, attempt_count, last_error FROM tag_jobs WHERE job_id LIKE 'st-m%' ORDER BY job_id`);
      expect(r.rows).toEqual([
        { job_id: "st-m1", passed: true, status: "PENDING", attempt_count: 0, last_error: null },
        { job_id: "st-m2", passed: false, status: "PENDING", attempt_count: 0, last_error: null },
        { job_id: "st-m3", passed: false, status: "PENDING", attempt_count: 0, last_error: null },
      ]);
    });

    it("a passed job waiting on tagger resolution stays passed: noteResolveNotFound and deferResolve keep the mark", async () => {
      await addJob("st-m1");
      await isolate();
      await mods.store.claimJobs(1, "claim:v1");
      await mods.store.markVisibilityPassed(["st-m1"], "claim:v1");
      expect(await mods.store.noteResolveNotFound("st-m1", "no address", 86400)).toBe(false);
      await mods.store.deferResolve("st-m1");
      await mods.store.releaseClaim("claim:v1");

      const [again] = await mods.store.claimJobs(1, "claim:v2");
      expect(again).toMatchObject({ jobId: "st-m1", visibilityPassed: true });
      await mods.store.releaseClaim("claim:v2");
    });

    it("a deferred job is claimable again once not_before has passed", async () => {
      await addJob("st-m1");
      await isolate();
      await mods.store.claimJobs(1, "claim:m1");
      await mods.store.deferJob("st-m1", "claim:m1", 60);
      expect(await mods.store.claimJobs(1, "claim:m2")).toEqual([]);

      await mods.db.getDb().execute(sql`UPDATE tag_jobs SET not_before = NOW() - interval '1 second' WHERE job_id = 'st-m1'`);
      const claimed = await mods.store.claimJobs(1, "claim:m3");
      expect(claimed.map((j) => j.jobId)).toEqual(["st-m1"]);
      expect(await state("st-m1")).toMatchObject({ status: "PENDING", batch_id: "claim:m3" });
      await mods.store.releaseClaim("claim:m3");
    });

    it("skipJob ends the job SKIPPED with the reason, not FAILED_FINAL", async () => {
      await addJob("st-m1");
      await isolate();
      await mods.store.claimJobs(1, "claim:m1");
      expect(await mods.store.skipJob("st-m1", "claim:m1", "skipped: cast is not shown in the Farcaster app")).toBe(true);
      expect(await state("st-m1")).toMatchObject({
        status: "SKIPPED",
        batch_id: null,
        attempt_count: 0,
        last_error: "skipped: cast is not shown in the Farcaster app",
      });
      expect(await mods.store.claimJobs(10, "claim:m2")).toEqual([]);
      expect(await mods.tagStore.countByStatus("SKIPPED")).toBeGreaterThanOrEqual(1);
    });

    it("deferJob and skipJob touch only a PENDING job under that claim", async () => {
      for (const id of ["st-m1", "st-m2", "st-m3"]) await addJob(id);
      await addRequest(hash(7), ["st-m1"], "BROADCAST");
      await setRow("st-m1", { status: "SUBMITTED", batchId: hash(7) }); // frozen into an open request
      await setRow("st-m2", { batchId: "claim:someone-else" });
      await setRow("st-m3", { status: "CONFIRMED", batchId: "claim:mine" });

      for (const [id, claim] of [
        ["st-m1", hash(7)],
        ["st-m1", "claim:mine"],
        ["st-m2", "claim:mine"],
        ["st-m3", "claim:mine"],
      ] as const) {
        expect(await mods.store.deferJob(id, claim, 60)).toBe(false);
        expect(await mods.store.skipJob(id, claim, "skipped")).toBe(false);
      }
      expect(await state("st-m1")).toMatchObject({ status: "SUBMITTED", batch_id: hash(7), wait: null, last_error: null });
      expect(await state("st-m2")).toMatchObject({ status: "PENDING", batch_id: "claim:someone-else", wait: null });
      expect(await state("st-m3")).toMatchObject({ status: "CONFIRMED", wait: null, last_error: null });
    });

    it("dead-letter rules hold: a job deferred for days is never dead-lettered or released as an orphan", async () => {
      await addJob("st-m1");
      await isolate();
      await mods.store.claimJobs(1, "claim:m1");
      await mods.store.deferJob("st-m1", "claim:m1", 60);
      // As if the submitter had been paused for two days.
      await mods.db
        .getDb()
        .execute(sql`UPDATE tag_jobs SET updated_at = NOW() - interval '2 days', created_at = NOW() - interval '2 days' WHERE job_id = 'st-m1'`);

      await mods.store.deadLetterStale(86400);
      expect(await mods.store.releaseOrphanedClaims(600)).toBe(0);
      const after = await state("st-m1");
      expect(after).toMatchObject({ status: "PENDING", batch_id: null, last_error: null });
      expect(after.wait).toBeGreaterThan(0);
    });

    it("a job released from an expired request keeps no deferral in the way", async () => {
      await addJob("st-m1");
      await isolate();
      await mods.store.claimJobs(1, "claim:m1");
      await mods.store.deferJob("st-m1", "claim:m1", 60);
      await mods.db.getDb().execute(sql`UPDATE tag_jobs SET not_before = NOW() - interval '1 second' WHERE job_id = 'st-m1'`);
      await mods.store.claimJobs(1, "claim:m2");
      await addRequest(hash(8), ["st-m1"], "PARKED");
      await setRow("st-m1", { batchId: hash(8) });

      await mods.store.expire(hash(8), "dead");
      expect((await mods.store.claimJobs(1, "claim:m3")).map((j) => j.jobId)).toEqual(["st-m1"]);
      await mods.store.releaseClaim("claim:m3");
    });
  });

  it("tagcaster-u4g: a claimed job carries the cast text, the cast timestamp as a number, and the stored username", async () => {
    await mods.tagStore.enqueue({
      jobId: "st-td",
      castHash: "st-td",
      fid: 1,
      targetURI: "https://warpcast.com/~/conversations/0xst-td",
      recordType: "discovery",
      tags: ["#a"],
      tagCount: 1,
      castText: "gm 🎉 frens #a",
      castTimestamp: 1_796_128_496,
    });
    await addJob("st-td-old"); // no cast text or timestamp, as queued before tagcaster-u4g
    await mods.db
      .getDb()
      .execute(sql`UPDATE tag_jobs SET batch_id = 'other' WHERE status = 'PENDING' AND batch_id IS NULL AND job_id NOT LIKE 'st-td%'`);

    await mods.store.setTagger("st-td", "0x00000000000000000000000000000000000000aa", "alice");
    await mods.store.setTagger("st-td-old", "0x00000000000000000000000000000000000000bb");

    const claimed = await mods.store.claimJobs(10, "claim:td");
    const withData = claimed.find((j) => j.jobId === "st-td")!;
    const old = claimed.find((j) => j.jobId === "st-td-old")!;
    expect(withData).toMatchObject({
      castText: "gm 🎉 frens #a",
      castTimestamp: 1_796_128_496,
      authorUsername: "alice",
      tagger: "0x00000000000000000000000000000000000000aa",
    });
    expect(old.castText).toBeUndefined();
    expect(old.castTimestamp).toBeUndefined();
    expect(old.authorUsername).toBeUndefined();
    await mods.store.releaseClaim("claim:td");
  });

  it("tagcaster-4q8: a job queued with a repeated tag is claimed with each tag once", async () => {
    await mods.tagStore.enqueue({
      jobId: "st-dup",
      castHash: "st-dup",
      fid: 1,
      targetURI: "https://warpcast.com/~/conversations/0xst-dup",
      recordType: "discovery",
      tags: ["#Clawcaster", "#clawcaster", "#Farcaster", "#Farcaster"],
      tagCount: 4,
    });
    const claimed = await mods.store.claimJobs(10, "claim:dup");
    const job = claimed.find((j) => j.jobId === "st-dup");
    expect(job?.tags).toEqual(["#Clawcaster", "#Farcaster"]);
    await mods.store.releaseClaim("claim:dup");
  });

  it("fix 2: markConfirmed sets CONFIRMED on every job of the request whatever its status", async () => {
    for (const id of ["st-c1", "st-c2"]) await addJob(id);
    await addRequest(hash(4), ["st-c1", "st-c2"], "BROADCAST");
    await setRow("st-c1", { status: "FAILED_FINAL", batchId: hash(4) });
    await setRow("st-c2", { status: "SUBMITTED", batchId: hash(4) });

    await mods.store.markConfirmed(hash(4), hash(99));
    for (const id of ["st-c1", "st-c2"]) {
      expect(await row(id)).toEqual({ status: "CONFIRMED", batch_id: hash(4), tx_hash: hash(99) });
    }
  });
});
