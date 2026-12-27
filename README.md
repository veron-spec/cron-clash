# cron-clash

A zero-dependency Node.js CLI that detects **cron schedule collisions, top-of-hour stampedes, missing concurrency guards, and syntax errors** offline across `vercel.json`, GitHub Actions workflows, and crontabs.

## Why `cron-clash`?

Teams often scatter cron jobs across `.github/workflows/*.yml`, `vercel.json`, and system crontabs. Two jobs scheduled independently (`0 * * * *` and `*/15 * * * *`, or two jobs firing two minutes apart) can quietly stampede databases or hit platform rate limits at the exact same UTC minute.

`cron-clash` simulates every schedule over a UTC window locally with zero external dependencies and zero network calls.

## Quick Start

Requires Node.js 20+.

```bash
# Scan vercel.json, .github/workflows/*.yml, and crontab in the current repo
node ./bin/cron-clash.js .

# Treat jobs firing within 3 minutes of each other as overlapping
node ./bin/cron-clash.js . --buffer 3 --hours 48

# Emit JSON and fail CI on warnings too
node ./bin/cron-clash.js . --format json --strict
```

## CLI Options

| Flag | Description |
| :--- | :--- |
| `path` | Repository root to inspect (default: `.`) |
| `-f, --file <path>` | Explicit schedule file (`vercel.json`, `.yml`, `crontab`, or `.json`, repeatable) |
| `-H, --hours <number>` | Simulation window in hours (default: `24`) |
| `-b, --buffer <minutes>` | Treat runs within `N` minutes as overlapping (default: `0`) |
| `--from <ISO>` | UTC start timestamp (default: `2026-01-01T00:00:00Z`) |
| `--format <text\|json>` | Output format (default: `text`) |
| `--strict` | Exit with code `1` on warnings as well as errors |

## What It Checks

1. **Exact & Buffered Collisions (`error`)**: Clusters multiple jobs firing at the same minute or within `--buffer` minutes and reports occurrence counts plus sample UTC timestamps.
2. **Invalid Cron Syntax (`error`)**: Validates 5-field POSIX syntax, ranges, steps, aliases (`JAN-DEC`, `SUN-SAT`), and `@hourly`/`@daily` macros before deployment.
3. **Top-of-Hour Stampedes (`warning`)**: Flags multi-hour schedules pinned to minute `:00` and recommends staggering.
4. **Missing GitHub Actions Concurrency (`warning`)**: Flags scheduled workflows missing a `concurrency:` guard.

## Running Tests

```bash
npm test
```

## Project Layout

```text
cron-clash/
├── bin/
│   └── cron-clash.js
├── src/
│   ├── analyzer.js
│   ├── cli.js
│   ├── cron.js
│   └── discovery.js
├── tests/
│   └── cron-clash.test.js
├── package.json
└── README.md
```

## License

MIT
