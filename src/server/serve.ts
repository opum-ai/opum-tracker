import type { LoadedTracker } from "../application/load-tracker.ts";
import { buildIssueRows } from "../application/issues.ts";
import { buildOverview } from "../application/overview.ts";
import { renderPage } from "./render.ts";

/**
 * The page handler: GET `/` only. Every other method and path gets 404, and no
 * endpoint mutates a task record (the read-only boundary, ADR section 14).
 * The page is rendered once from the loaded snapshot.
 */
export function createHandler(
  loaded: LoadedTracker,
  repository: string,
): (request: Request) => Response {
  const html = renderPage({
    overview: buildOverview(loaded, repository),
    issues: buildIssueRows(loaded.records),
  });
  return (request: Request): Response => {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/") {
      return new Response("Not found\n", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  };
}

export interface ServerOptions {
  readonly loaded: LoadedTracker;
  readonly repository: string;
  /** 0 (the default) asks the OS for a free port. */
  readonly port?: number;
}

export interface Server {
  readonly url: URL;
}

/** Serve on the loopback interface only. */
export function startServer(options: ServerOptions): Server {
  const fetch = createHandler(options.loaded, options.repository);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    fetch,
  });
  return { url: server.url };
}
