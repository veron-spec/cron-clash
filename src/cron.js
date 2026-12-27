/**
 * Pure 5-field POSIX cron parser and UTC slot evaluator.
 */

const MONTH_ALIASES = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12,
};

const DOW_ALIASES = {
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6,
};

const MACROS = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};

function parseNumberOrAlias(token, min, max, aliases, allowSevenAsZero = false) {
  const upper = token.toUpperCase();
  if (aliases && Object.prototype.hasOwnProperty.call(aliases, upper)) {
    return aliases[upper];
  }
  if (!/^\d+$/.test(token)) {
    throw new Error(`Invalid token '${token}'`);
  }
  let num = Number(token);
  if (allowSevenAsZero && num === 7) {
    num = 0;
  }
  if (num < min || num > max) {
    throw new Error(`Value '${token}' out of range [${min}, ${max}]`);
  }
  return num;
}

function parseField(fieldExpr, min, max, aliases, allowSevenAsZero = false) {
  const values = new Set();
  const trimmed = fieldExpr.trim();
  if (!trimmed) {
    throw new Error("Empty cron field");
  }

  const isWildcard = trimmed === "*";
  for (const part of trimmed.split(",")) {
    if (!part) {
      throw new Error(`Empty list element in '${fieldExpr}'`);
    }
    const slashParts = part.split("/");
    if (slashParts.length > 2) {
      throw new Error(`Invalid step syntax in '${part}'`);
    }

    const [rangePart, stepPart] = slashParts;
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) <= 0) {
        throw new Error(`Invalid step '${stepPart}' in '${part}'`);
      }
      step = Number(stepPart);
    }

    if (rangePart === "*") {
      for (let v = min; v <= max; v += step) {
        values.add(v);
      }
      continue;
    }

    if (rangePart.includes("-")) {
      const bounds = rangePart.split("-");
      if (bounds.length !== 2 || !bounds[0] || !bounds[1]) {
        throw new Error(`Invalid range '${rangePart}'`);
      }
      let start = parseNumberOrAlias(bounds[0], min, max, aliases, allowSevenAsZero);
      let end = parseNumberOrAlias(bounds[1], min, max, aliases, allowSevenAsZero);
      // Support MON-SUN where SUN resolves to 0 by treating end 0 as 7 when wrapping from >0.
      if (allowSevenAsZero && end === 0 && start > 0) {
        end = 7;
      }
      if (start > end) {
        throw new Error(`Range start exceeds end in '${rangePart}'`);
      }
      for (let v = start; v <= end; v += step) {
        values.add(allowSevenAsZero && v === 7 ? 0 : v);
      }
      continue;
    }

    if (stepPart !== undefined) {
      const start = parseNumberOrAlias(rangePart, min, max, aliases, allowSevenAsZero);
      for (let v = start; v <= max; v += step) {
        values.add(allowSevenAsZero && v === 7 ? 0 : v);
      }
      continue;
    }

    values.add(parseNumberOrAlias(rangePart, min, max, aliases, allowSevenAsZero));
  }

  return { values, isWildcard };
}

/**
 * Parse a 5-field POSIX cron expression (or standard @macro) into field sets.
 */
export function parseCron(expression) {
  const raw = String(expression ?? "").trim();
  if (!raw) {
    throw new Error("Cron expression cannot be empty");
  }
  const normalized = MACROS[raw.toLowerCase()] ?? raw;
  const parts = normalized.split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Expected 5 cron fields, got ${parts.length} in '${raw}'`);
  }

  const minute = parseField(parts[0], 0, 59, null);
  const hour = parseField(parts[1], 0, 23, null);
  const dayOfMonth = parseField(parts[2], 1, 31, null);
  const month = parseField(parts[3], 1, 12, MONTH_ALIASES);
  const dayOfWeek = parseField(parts[4], 0, 6, DOW_ALIASES, true);

  return {
    expression: raw,
    normalized,
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
  };
}

export function matchesUtcDate(parsed, date) {
  const min = date.getUTCMinutes();
  const hr = date.getUTCHours();
  const dom = date.getUTCDate();
  const mon = date.getUTCMonth() + 1;
  const dow = date.getUTCDay();

  if (!parsed.minute.values.has(min)) return false;
  if (!parsed.hour.values.has(hr)) return false;
  if (!parsed.month.values.has(mon)) return false;

  // POSIX rule: if both day-of-month and day-of-week are restricted, match either.
  if (!parsed.dayOfMonth.isWildcard && !parsed.dayOfWeek.isWildcard) {
    return parsed.dayOfMonth.values.has(dom) || parsed.dayOfWeek.values.has(dow);
  }
  return parsed.dayOfMonth.values.has(dom) && parsed.dayOfWeek.values.has(dow);
}

/**
 * Generate UTC firing timestamps (ms) in [startMs, startMs + hours * 3600_000).
 */
export function expandOccurrences(parsed, startMs, hours) {
  const totalMinutes = Math.max(1, Math.round(hours * 60));
  const alignedStart = Math.floor(startMs / 60000) * 60000;
  const occurrences = [];

  for (let i = 0; i < totalMinutes; i++) {
    const ts = alignedStart + i * 60000;
    const d = new Date(ts);
    if (matchesUtcDate(parsed, d)) {
      occurrences.push(ts);
    }
  }
  return occurrences;
}
