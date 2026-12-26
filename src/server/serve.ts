import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

import type { Live } from "../data/live.ts";
import type { TrackerJson } from "../model/json.ts";
import { handleApi } from "./api.ts";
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
  /** What `--json` prints: the page shows the same, as read at the start. */
  readonly data: TrackerJson;
  readonly port: number;
}

/**
 * The page handler: GET `/` on the accepted Host only. Every other method,
 * path or Host gets an error, and no endpoint mutates a task record (the
 * read-only boundary, ADR section 14). The page is rendered once.
 */
export function createHandler(
  options: HandlerOptions,
): (request: Request) => Response {
  const { data, port } = options;
  const html = renderPage({
    overview: data.overview,
    issues: data.issues,
    release: data.release,
    decisions: data.decisions,
    planner: data.planner,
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

/**
 * The path of a request target: `/...` as sent, or the path of an absolute
 * `http://host/...` target. Null for anything else, such as `*`. The Host
 * header, never the target's own host, is what the handler checks.
 */
function targetPath(target: string): string | null {
  if (target.startsWith("/")) return target;
  if (!/^https?:\/\//i.test(target)) return null;
  try {
    const url = new URL(target);
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

/** How many Host lines the request carries, in any upper or lower case. */
function hostLines(rawHeaders: readonly string[]): number {
  // Names and values alternate, so every even place holds a name.
  return rawHeaders.filter(
    (name, index) => index % 2 === 0 && name.toLowerCase() === "host",
  ).length;
}

/** The request as the handler reads it, or null when it cannot be read. */
function toRequest(incoming: IncomingMessage, port: number): Request | null {
  const path = targetPath(incoming.url ?? "/");
  if (path === null) return null;
  try {
    return new Request(`http://127.0.0.1:${port}${path}`, {
      // The handler only asks whether this is a GET, and `Request` refuses to
      // carry some methods (TRACE), so every other method travels as one.
      method: incoming.method === "GET" ? "GET" : "POST",
      headers: new Headers(
        incoming.headers as Record<string, string | string[]>,
      ),
    });
  } catch {
    return null;
  }
}

export interface ServerOptions {
  readonly data: TrackerJson;
  /** What `/api/view` and `/api/changes` answer from; without it, neither. */
  readonly live?: Live;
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
  let lastServerError = "";
  const server = createServer((request, response) => {
    const webRequest = toRequest(request, port);
    const current = handler;
    // The addresses under /api/ answer for themselves, after the same Host
    // check as the page; a request that fails it gets the page's answer.
    if (
      options.live !== undefined &&
      current !== undefined &&
      webRequest !== null &&
      hostLines(request.rawHeaders) <= 1 &&
      hostAllowed(webRequest, port) &&
      handleApi(request, response, options.live)
    )
      return;
    let webResponse: Response;
    if (current === undefined) {
      webResponse = plain(503, "Server is starting");
    } else if (hostLines(request.rawHeaders) > 1) {
      webResponse = plain(421, "Misdirected request: more than one Host line.");
    } else if (webRequest === null) {
      webResponse = plain(400, "Bad request");
    } else {
      try {
        webResponse = current(webRequest);
      } catch {
        webResponse = plain(400, "Bad request");
      }
    }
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

  // Every header line is kept, so every Host line is counted; the limit on the
  // size of all headers still applies.
  server.maxHeadersCount = 0;

  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      // A failed accept is reported here. Without a handler it would end the
      // program, and the server can go on serving. The same text prints once,
      // so a repeated error does not repeat its line.
      server.on("error", (error) => {
        const line = `opum-tracker: the server reported an error: ${error.message}`;
        if (line !== lastServerError) {
          lastServerError = line;
          console.error(line);
        }
      });
      const address = server.address() as AddressInfo;
      port = address.port;
      handler = createHandler({ data: options.data, port });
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
