import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { analyzeSchedules } from "../src/analyzer.js";
import { runCli } from "../src/cli.js";
import { expandOccurrences, parseCron } from "../src/cron.js";
import { discoverSchedules } from "../src/discovery.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function withTempRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cron-clash-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("parseCron handles ranges, steps, aliases, macros, and POSIX dom/dow OR", () => {
  const p = parseCron("5-35/15 9-17 * JAN-MAR MON-FRI");
  assert.deepEqual([...p.minute.values], [5, 20, 35]);
  assert.equal(p.hour.values.has(12), true);
  assert.equal(p.month.values.has(2), true);
  assert.equal(p.dayOfWeek.values.has(0), false);

  const macro = parseCron("@hourly");
  assert.equal(macro.normalized, "0 * * * *");

  // Both dom=15 and dow=MON(1) restricted -> matches either Jan 15 (Thu) or Jan 5 (Mon)
  const both = parseCron("0 12 15 1 MON");
  const occ = expandOccurrences(both, Date.UTC(2026, 0, 1, 0, 0), 24 * 20);
  const iso = occ.map((t) => new Date(t).toISOString());
  assert.equal(iso.includes("2026-01-05T12:00:00.000Z"), true);
  assert.equal(iso.includes("2026-01-15T12:00:00.000Z"), true);

  assert.throws(() => parseCron("60 * * * *"));
  assert.throws(() => parseCron("*/0 * * * *"));
  assert.throws(() => parseCron("* * *"));
});

test("discovers vercel.json, GitHub workflows, and crontab and detects collisions", () => {
  withTempRepo((dir) => {
    fs.writeFileSync(
      path.join(dir, "vercel.json"),
      JSON.stringify({
        crons: [
          { path: "/api/cron/sync", schedule: "0 * * * *" },
          { path: "/api/cron/digest", schedule: "2 * * * *" },
        ],
      }),
      "utf8"
    );

    const wfDir = path.join(dir, ".github", "workflows");
    fs.mkdirSync(wfDir, { recursive: true });
    fs.writeFileSync(
      path.join(wfDir, "nightly.yml"),
      [
        "name: Nightly Audit",
        "on:",
        "  schedule:",
        "    - cron: '0 * * * *'",
        "jobs:",
        "  run:",
        "    runs-on: ubuntu-latest",
      ].join("\n"),
      "utf8"
    );

    fs.writeFileSync(
      path.join(dir, "crontab"),
      "17 3 * * * /usr/local/bin/cleanup.sh\n",
      "utf8"
    );

    const { scannedFiles, jobs } = discoverSchedules(dir);
    assert.equal(scannedFiles, 3);
    assert.equal(jobs.length, 4);

    // Exact collision between /api/cron/sync and Nightly Audit at :00
    const exactReport = analyzeSchedules(jobs, { hours: 6, bufferMinutes: 0 });
    assert.equal(exactReport.collisions.length, 1);
    assert.deepEqual(exactReport.collisions[0].jobs, ["/api/cron/sync", "Nightly Audit"]);
    assert.equal(exactReport.collisions[0].occurrences, 6);

    const kinds = new Set(exactReport.findings.map((f) => f.kind));
    assert.equal(kinds.has("collision"), true);
    assert.equal(kinds.has("top-of-hour-stampede"), true);
    assert.equal(kinds.has("missing-concurrency"), true);

    // With buffer=3, /api/cron/digest (:02) also clashes with the :00 cluster
    const bufferedReport = analyzeSchedules(jobs, { hours: 6, bufferMinutes: 3 });
    assert.equal(bufferedReport.collisions.length, 1);
    assert.equal(bufferedReport.collisions[0].jobs.length, 3);
  });
});

test("clean staggered schedules with concurrency pass with zero findings", () => {
  withTempRepo((dir) => {
    const wfDir = path.join(dir, ".github", "workflows");
    fs.mkdirSync(wfDir, { recursive: true });
    fs.writeFileSync(
      path.join(wfDir, "sync.yml"),
      [
        "name: Staggered Sync",
        "on:",
        "  schedule:",
        "    - cron: '13 * * * *'",
        "concurrency:",
        "  group: staggered-sync",
        "  cancel-in-progress: true",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir, "vercel.json"),
      JSON.stringify({
        crons: [{ path: "/api/cron/cleanup", schedule: "41 * * * *" }],
      }),
      "utf8"
    );

    const out = [];
    const code = runCli([dir, "--buffer", "5", "--strict", "--format", "json"], {
      out: (s) => out.push(s),
      err: () => {},
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(out.join("\n"));
    assert.equal(parsed.errors, 0);
    assert.equal(parsed.warnings, 0);
    assert.equal(parsed.jobCount, 2);
  });
});

test("CLI binary runs end-to-end and flags invalid cron expressions", () => {
  withTempRepo((dir) => {
    fs.writeFileSync(
      path.join(dir, "vercel.json"),
      JSON.stringify({
        crons: [{ path: "/api/cron/broken", schedule: "99 * * * *" }],
      }),
      "utf8"
    );

    const binPath = path.join(REPO_ROOT, "bin", "cron-clash.js");
    assert.throws(
      () =>
        execFileSync(process.execPath, [binPath, dir, "--format", "json"], {
          encoding: "utf8",
        }),
      (err) => {
        assert.equal(err.status, 1);
        const payload = JSON.parse(err.stdout);
        assert.equal(payload.errors, 1);
        assert.equal(payload.findings[0].kind, "invalid-cron");
        return true;
      }
    );
  });
});
