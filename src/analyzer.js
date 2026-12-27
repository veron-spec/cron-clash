import { expandOccurrences, parseCron } from "./cron.js";

/**
 * Analyze discovered cron jobs for syntax errors, collisions, stampedes, and concurrency guards.
 */
export function analyzeSchedules(jobs, options = {}) {
  const hours = options.hours ?? 24;
  const bufferMinutes = options.bufferMinutes ?? 0;
  const startMs = options.startMs ?? Date.UTC(2026, 0, 1, 0, 0, 0);

  const findings = [];
  const parsedJobs = [];

  for (const job of jobs) {
    if (job.parseError) {
      findings.push({
        severity: "error",
        kind: "invalid-config",
        source: job.source,
        line: job.line,
        message: job.parseError,
      });
      continue;
    }

    let parsed;
    try {
      parsed = parseCron(job.schedule);
    } catch (err) {
      findings.push({
        severity: "error",
        kind: "invalid-cron",
        source: job.source,
        line: job.line,
        job: job.name,
        schedule: job.schedule,
        message: `Invalid cron expression '${job.schedule}' for '${job.name}': ${err.message}`,
      });
      continue;
    }

    const occurrences = expandOccurrences(parsed, startMs, hours);
    parsedJobs.push({
      ...job,
      parsed,
      occurrences,
      nextAt: occurrences.length > 0 ? new Date(occurrences[0]).toISOString() : null,
    });

    // Top-of-hour (:00) stampede warning when minute is fixed to 0 and runs across multiple hours.
    if (
      parsed.minute.values.size === 1 &&
      parsed.minute.values.has(0) &&
      parsed.hour.values.size > 1
    ) {
      findings.push({
        severity: "warning",
        kind: "top-of-hour-stampede",
        source: job.source,
        line: job.line,
        job: job.name,
        schedule: job.schedule,
        message: `Job '${job.name}' runs at minute :00 (${job.schedule}); stagger to an off-peak minute (e.g. :07 or :17) to avoid platform queue spikes.`,
      });
    }

    // GitHub Actions scheduled workflow without concurrency guard.
    if (job.kind === "github-actions" && !job.hasConcurrency) {
      findings.push({
        severity: "warning",
        kind: "missing-concurrency",
        source: job.source,
        line: job.line,
        job: job.name,
        schedule: job.schedule,
        message: `Workflow '${job.name}' has no 'concurrency:' guard against slow-queue overlap.`,
      });
    }
  }

  // Build sorted timeline of all firing events to detect exact or buffered collisions.
  const events = [];
  for (let idx = 0; idx < parsedJobs.length; idx++) {
    const job = parsedJobs[idx];
    for (const ts of job.occurrences) {
      events.push({ ts, jobIdx: idx, job });
    }
  }
  events.sort((a, b) => a.ts - b.ts || a.jobIdx - b.jobIdx);

  const bufferMs = Math.max(0, bufferMinutes) * 60000;
  const clusterMap = new Map();

  let i = 0;
  while (i < events.length) {
    const groupEvents = [events[i]];
    const distinctIdx = new Set([events[i].jobIdx]);
    let j = i + 1;
    while (j < events.length && events[j].ts - events[i].ts <= bufferMs) {
      groupEvents.push(events[j]);
      distinctIdx.add(events[j].jobIdx);
      j++;
    }

    if (distinctIdx.size >= 2) {
      const sortedIndices = [...distinctIdx].sort((a, b) => a - b);
      const key = sortedIndices.join(",");
      const names = sortedIndices.map((k) => parsedJobs[k].name);
      const firstTs = groupEvents[0].ts;
      const lastTs = groupEvents[groupEvents.length - 1].ts;
      const gapMinutes = Math.round((lastTs - firstTs) / 60000);

      if (!clusterMap.has(key)) {
        clusterMap.set(key, {
          jobs: names,
          sources: sortedIndices.map((k) => `${parsedJobs[k].source}:${parsedJobs[k].line}`),
          occurrences: 0,
          minGapMinutes: gapMinutes,
          samples: [],
        });
      }
      const entry = clusterMap.get(key);
      entry.occurrences += 1;
      entry.minGapMinutes = Math.min(entry.minGapMinutes, gapMinutes);
      if (entry.samples.length < 3) {
        entry.samples.push(new Date(firstTs).toISOString());
      }
      i = j;
    } else {
      i += 1;
    }
  }

  const collisions = [...clusterMap.values()];
  for (const col of collisions) {
    const desc =
      col.minGapMinutes === 0
        ? "fire at the exact same minute"
        : `fire within ${col.minGapMinutes} minute(s) of each other`;
    findings.push({
      severity: "error",
      kind: "collision",
      source: col.sources.join(", "),
      line: 1,
      jobs: col.jobs,
      occurrences: col.occurrences,
      samples: col.samples,
      message: `Collision (${col.occurrences}x in ${hours}h window): [${col.jobs.join(", ")}] ${desc} (e.g. ${col.samples[0]}).`,
    });
  }

  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;

  return {
    windowHours: hours,
    bufferMinutes,
    startAt: new Date(startMs).toISOString(),
    jobCount: jobs.length,
    jobs: parsedJobs.map((j) => ({
      name: j.name,
      source: j.source,
      line: j.line,
      kind: j.kind,
      schedule: j.schedule,
      runsInWindow: j.occurrences.length,
      nextAt: j.nextAt,
    })),
    collisions,
    findings,
    errors,
    warnings,
  };
}
