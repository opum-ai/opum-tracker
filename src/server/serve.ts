import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import type { CurrentRelease } from "../application/current-release.ts";
import type { LoadedDecisions } from "../application/decisions.ts";
import type { LoadedPlanner } from "../application/planner.ts";
import { buildIssueRows } from "../application/issues.ts";
import type { LoadedTracker } from "../application/load-tracker.ts";
import { buildOverview } from "../application/overview.ts";
import { inlineScriptHash, renderPage } from "./render.ts";

const NOSNIFF = { "x-content-type-options": "nosniff" } as const;

function plain(status: number, message: string): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { ...NOSNIFF, "content-type": "text/plain; charset=utf-8" },
  });
}

/**
 * DNS rebinding (B1): a page on another origin that rebinds to 127.0.0.1
 * arrives with its own Host, which would otherwise read `/` as same-origin.
 * Only the exact bound host and port are accepted. RFC 7230 lets a client omit
 * the default port from Host, so on port 80 the bare loopback names are the
 * same origin (OTRK-7 item 2).
 */
function hostAllowed(request: Request, port: number): boolean {
  const host = request.headers.get("host");
  if (host === `127.0.0.1:${port}` || host === `localhost:${port}`) return true;
  return port === 80 && (host === "127.0.0.1" || host === "localhost");
}

export interface HandlerOptions {
  readonly loaded: LoadedTracker;
  readonly repository: string;
  readonly port: number;
  readonly release: CurrentRelease;
  readonly decisions: LoadedDecisions;
  readonly planner: LoadedPlanner;
}

/**
 * The page handler: GET `/` on the accepted Host only. Every other method,
 * path or Host gets an error, and no endpoint mutates a task record (the
 * read-only boundary, ADR section 14). The page is rendered once.
 */
export function createHandler(
  options: HandlerOptions,
): (request: Request) => Response {
  const { loaded, repository, port } = options;
  const html = renderPage({
    overview: buildOverview(loaded, repository),
    issues: buildIssueRows(loaded.records),
    release: options.release,
    decisions: options.decisions,
    planner: options.planner,
  });
  const contentSecurityPolicy = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `script-src 'sha256-${inlineScriptHash()}'`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return (request: Request): Response => {
    if (!hostAllowed(request, port)) {
      return plain(
        421,
        "Misdirected request: Host is not 127.0.0.1 or localhost on this port.",
      );
    }
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/") {
      return plain(404, "Not found");
    }
    return new Response(html, {
      headers: {
        ...NOSNIFF,
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": contentSecurityPolicy,
      },
    });
  };
}

export interface ServerOptions {
  readonly loaded: LoadedTracker;
  readonly repository: string;
  readonly release: CurrentRelease;
  readonly decisions: LoadedDecisions;
  readonly planner: LoadedPlanner;
  /** 0 (the default) asks the OS for a free port. */
  readonly port?: number;
}

export interface Server {
  readonly url: URL;
  readonly port: number;
  stop(force?: boolean): void;
}

/**
 * Serve on the loopback interface only. Resolves once the port is bound, so a
 * port conflict rejects (the caller prints one line and exits 1, as before).
 */
export function startServer(options: ServerOptions): Promise<Server> {
  // The port is known only once the OS has bound it; the handler needs it for
  // the Host check, so both are set from the listening callback. A request
  // cannot arrive before that callback ran.
  let port = 0;
  let handler: ((request: Request) => Response) | undefined;
  const server = createServer((request, response) => {
    const webRequest = new Request(
      `http://127.0.0.1:${port}${request.url ?? "/"}`,
      {
        method: request.method ?? "GET",
        headers: new Headers(
          request.headers as Record<string, string | string[]>,
        ),
      },
    );
    const current = handler;
    const webResponse =
      current === undefined
        ? plain(503, "Server is starting")
        : current(webRequest);
    const headers: Record<string, string> = {};
    webResponse.headers.forEach((value, key) => {
      headers[key] = value;
    });
    void webResponse.text().then(
      (body) => {
        response.writeHead(webResponse.status, headers);
        response.end(body);
      },
      () => {
        response.destroy();
      },
    );
  });

  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      port = address.port;
      handler = createHandler({
        loaded: options.loaded,
        repository: options.repository,
        port,
        release: options.release,
        decisions: options.decisions,
        planner: options.planner,
      });
      resolvePromise({
        url: new URL(`http://127.0.0.1:${port}/`),
        port,
        stop: (force?: boolean) => {
          if (force) server.closeAllConnections();
          server.close();
        },
      });
    });
  });
}
