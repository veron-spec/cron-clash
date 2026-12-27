import fs from "node:fs";
import path from "node:path";

function stripYamlComment(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (
    (trimmed.startsWith("'") && trimmed.includes("'", 1)) ||
    (trimmed.startsWith('"') && trimmed.includes('"', 1))
  ) {
    const q = trimmed[0];
    const endIdx = trimmed.indexOf(q, 1);
    return trimmed.slice(1, endIdx).trim();
  }
  const hashIdx = trimmed.indexOf(" #");
  return (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).trim();
}

export function extractWorkflowSchedules(relFile, text) {
  const lines = text.split(/\r?\n/);
  const hasConcurrency = lines.some((line) => /^\s*concurrency\s*:/.test(line));
  let workflowName = path.basename(relFile);

  for (const line of lines) {
    const m = /^name\s*:\s*(.+)$/.exec(line);
    if (m) {
      const candidate = stripYamlComment(m[1]);
      if (candidate) workflowName = candidate;
      break;
    }
  }

  const jobs = [];
  let inSchedule = false;
  let scheduleIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;

    const indent = line.search(/\S/);
    if (/^\s*schedule\s*:\s*(?:#.*)?$/.test(line)) {
      inSchedule = true;
      scheduleIndent = indent;
      continue;
    }

    if (inSchedule) {
      if (indent <= scheduleIndent && !/^\s*-/.test(line)) {
        inSchedule = false;
        continue;
      }
      const cronMatch = /^\s*-\s*cron\s*:\s*(.+)$/.exec(line);
      if (cronMatch) {
        const expr = stripYamlComment(cronMatch[1]);
        jobs.push({
          name: workflowName,
          source: relFile,
          line: i + 1,
          kind: "github-actions",
          schedule: expr,
          hasConcurrency,
        });
      }
    }
  }

  return jobs;
}

export function extractVercelSchedules(relFile, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return [
      {
        name: relFile,
        source: relFile,
        line: 1,
        kind: "vercel",
        schedule: "",
        parseError: `Invalid JSON: ${err.message}`,
      },
    ];
  }

  if (!Array.isArray(data?.crons)) return [];
  return data.crons.map((entry, idx) => ({
    name: String(entry?.path || `vercel-cron-${idx + 1}`),
    source: relFile,
    line: 1,
    kind: "vercel",
    schedule: String(entry?.schedule ?? ""),
  }));
}

export function extractCrontabSchedules(relFile, text) {
  const jobs = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith("#") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(raw)) {
      continue;
    }

    if (raw.startsWith("@")) {
      const m = /^(@\w+)\s+(.+)$/.exec(raw);
      if (m) {
        jobs.push({
          name: m[2].trim(),
          source: relFile,
          line: i + 1,
          kind: "crontab",
          schedule: m[1],
        });
      }
      continue;
    }

    const parts = raw.split(/\s+/);
    if (parts.length >= 6) {
      jobs.push({
        name: parts.slice(5).join(" "),
        source: relFile,
        line: i + 1,
        kind: "crontab",
        schedule: parts.slice(0, 5).join(" "),
      });
    }
  }
  return jobs;
}

export function extractJsonSchedules(relFile, text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : Array.isArray(data?.crons) ? data.crons : [];
  return list.map((item, idx) => ({
    name: String(item?.name || item?.path || `job-${idx + 1}`),
    source: relFile,
    line: 1,
    kind: "json",
    schedule: String(item?.schedule ?? item?.cron ?? ""),
  }));
}

function readSchedulesFromFile(rootDir, filePath) {
  const rel = path.relative(rootDir, filePath).replaceAll("\\", "/") || path.basename(filePath);
  const text = fs.readFileSync(filePath, "utf8");
  const base = path.basename(filePath).toLowerCase();

  if (base === "vercel.json") {
    return extractVercelSchedules(rel, text);
  }
  if (base.endsWith(".json")) {
    return extractJsonSchedules(rel, text);
  }
  if (base.endsWith(".yml") || base.endsWith(".yaml")) {
    return extractWorkflowSchedules(rel, text);
  }
  return extractCrontabSchedules(rel, text);
}

/**
 * Discover cron jobs from explicit files or standard repo locations.
 */
export function discoverSchedules(targetPath, explicitFiles = []) {
  const resolved = path.resolve(targetPath);
  const files = [];

  if (explicitFiles.length > 0) {
    for (const f of explicitFiles) {
      files.push(path.resolve(resolved, f));
    }
  } else {
    const vercelFile = path.join(resolved, "vercel.json");
    if (fs.existsSync(vercelFile) && fs.statSync(vercelFile).isFile()) {
      files.push(vercelFile);
    }

    const workflowsDir = path.join(resolved, ".github", "workflows");
    if (fs.existsSync(workflowsDir) && fs.statSync(workflowsDir).isDirectory()) {
      for (const entry of fs.readdirSync(workflowsDir).sort()) {
        if (entry.endsWith(".yml") || entry.endsWith(".yaml")) {
          files.push(path.join(workflowsDir, entry));
        }
      }
    }

    for (const name of ["crontab", "crontab.txt"]) {
      const candidate = path.join(resolved, name);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        files.push(candidate);
      }
    }
  }

  const jobs = [];
  for (const filePath of files) {
    jobs.push(...readSchedulesFromFile(resolved, filePath));
  }
  return { scannedFiles: files.length, jobs };
}
