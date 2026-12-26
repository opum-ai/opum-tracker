# Opum Tracker

Opum Tracker is a free, local page that shows the tasks, decisions and plan of
the one repository it runs in, with tabs for Overview, Issues, Current release,
Decisions and Planner. It reads, and never writes, Opum Tasks records
(`.opum/tasks/`, or `.quest/` in an older workspace). To change a task, use
`opum-tasks`.

## Requirements

Opum Tracker needs Node 22 or newer. Git and Opum Tasks have to be installed.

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

The server answers only `GET /`, `GET /api/view` and `GET /api/changes`, for the
host `127.0.0.1:<port>` or `localhost:<port>` (on port 80 the bare host is also
accepted). There is no write path.

## Development

Node is pinned by `.node-version`.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm test
```

## License

MIT
