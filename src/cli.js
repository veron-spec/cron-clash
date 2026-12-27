import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { analyzeSchedules } from "./analyzer.js";
import { discoverSchedules } from "./discovery.js";

const HELP_TEXT = `cron-clash - Detect cron collisions, stampedes, and syntax errors offline

Usage:
  cron-clash [path] [options]

Options:
  -f, --file <path>      Explicit schedule file to inspect (repeatable)
  -H, --hours <number>   Simulation window in hours (default: 24)
  -b, --buffer <minutes> Treat runs within N minutes as overlapping (default: 0)
      --from <ISO>       UTC start timestamp (default: 2026-01-01T00:00:00Z)
      --format <type>    Output format: text | json (default: text)
      --strict           Exit with code 1 on warnings as well as errors
  -h, --help             Show this help message`;

function formatText(report, scannedFiles) {
  const lines = [
    `cron-clash: scanned ${scannedFiles} file(s), found ${report.jobCount} cron job(s) (window: ${report.windowHours}h UTC, buffer: ${report.bufferMinutes}m)`,
  ];

  if (report.jobs.length > 0) {
    lines.push("Schedules:");
    for (const job of report.jobs) {
      lines.push(
        `  - ${job.name} [${job.schedule}] (${job.source}:${job.line}) -> ${job.runsInWindow} run(s), first: ${job.nextAt ?? "none"}`
      );
    }
  }

  if (report.findings.length === 0) {
    lines.push("OK: No cron collisions or schedule hazards detected.");
    return lines.join("\n");
  }

  lines.push("Findings:");
  for (const f of report.findings) {
    lines.push(`  [${f.severity.toUpperCase()}] (${f.kind}) ${f.source}: ${f.message}`);
  }
  lines.push(`Summary: ${report.errors} error(s), ${report.warnings} warning(s).`);
  return lines.join("\n");
}

export function runCli(argv, io = { out: console.log, err: console.error }) {
  let parsedArgs;
  try {
    parsedArgs = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        file: { type: "string", short: "f", multiple: true },
        hours: { type: "string", short: "H", default: "24" },
        buffer: { type: "string", short: "b", default: "0" },
        from: { type: "string", default: "2026-01-01T00:00:00Z" },
        format: { type: "string", default: "text" },
        strict: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    io.err(`Error: ${err.message}`);
    return 2;
  }

  const { values, positionals } = parsedArgs;
  if (values.help) {
    io.out(HELP_TEXT);
    return 0;
  }

  const targetPath = positionals[0] || ".";
  if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isDirectory()) {
    io.err(`Error: '${path.resolve(targetPath)}' is not an existing directory.`);
    return 2;
  }

  const hours = Number(values.hours);
  const bufferMinutes = Number(values.buffer);
  const startMs = Date.parse(values.from);
  if (!Number.isFinite(hours) || hours <= 0) {
    io.err("Error: --hours must be a positive number.");
    return 2;
  }
  if (!Number.isFinite(bufferMinutes) || bufferMinutes < 0) {
    io.err("Error: --buffer must be a non-negative number.");
    return 2;
  }
  if (Number.isNaN(startMs)) {
    io.err("Error: --from must be a valid ISO timestamp.");
    return 2;
  }
  if (values.format !== "text" && values.format !== "json") {
    io.err("Error: --format must be 'text' or 'json'.");
    return 2;
  }

  let discovered;
  try {
    discovered = discoverSchedules(targetPath, values.file || []);
  } catch (err) {
    io.err(`Error reading schedules: ${err.message}`);
    return 2;
  }

  const report = analyzeSchedules(discovered.jobs, {
    hours,
    bufferMinutes,
    startMs,
  });

  if (values.format === "json") {
    io.out(JSON.stringify({ scannedFiles: discovered.scannedFiles, ...report }, null, 2));
  } else {
    io.out(formatText(report, discovered.scannedFiles));
  }

  if (report.errors > 0) return 1;
  if (values.strict && report.warnings > 0) return 1;
  return 0;
}
