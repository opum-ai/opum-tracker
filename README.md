# Opum Tracker

Opum Tracker is a free, local page that shows the tasks, decisions and plan of
the one repository it runs in, with tabs for Overview, Issues, Current release,
Decisions and Planner. It reads, and never writes, Opum Tasks records
(`.opum/tasks/`, or `.quest/` in an older workspace): a task change runs
`opum tasks`, so Opum Tasks stays the only writer and the page stays read-only.

## Requirements

Opum Tracker starts under Node and runs on Bun 1.3.14 or newer. Install Bun
from https://bun.sh:

macOS and Linux:

```sh
curl -fsSL https://bun.sh/install | bash
```

Windows PowerShell:

```powershell
powershell -c "irm bun.sh/install.ps1 | iex"
```

## Install and start

Install with npm:

```sh
npm install -g @opum-ai/tracker
```

Or, with Opum Core:

```sh
opum add tracker
```

In a repository that uses Opum Tasks, run `opum-tracker` (or `opum tracker`
with Opum Core) and open the address it prints. The server listens only on
127.0.0.1.

Options:

- `--json` prints the models as JSON.
- `--root <path>` reads another repository.
- `--port <n>` binds a port (0 = an OS-chosen free port).
- `--help` shows the help text.
- `--version` prints the version.

The server answers only GET / for Host 127.0.0.1:<port> or localhost:<port>
(on port 80 the bare host is also accepted). There is no write path.

## Development

Bun is pinned by `.bun-version`.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run lint
bun test
```

## License

MIT
