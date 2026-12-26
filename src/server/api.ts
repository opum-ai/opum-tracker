/**
 * server/api.ts — the two addresses the page asks: `/api/view` and
 * `/api/changes`. The caller has checked the Host. Both answer only the page
 * itself (`Sec-Fetch-Site: same-origin`), and only GET.
 */
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Live } from "../data/live.ts";

const HEADERS = {
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
} as const;

const JSON_TYPE = "application/json; charset=utf-8";

/** Every error has this form, and none carries a program's text. */
function refuse(
  response: ServerResponse,
  status: number,
  error: string,
  extra: Record<string, string> = {},
): void {
  response.writeHead(status, {
    ...HEADERS,
    ...extra,
    "content-type": JSON_TYPE,
  });
  response.end(`${JSON.stringify({ error })}\n`);
}

function sendView(response: ServerResponse, live: Live): void {
  const gone = new AbortController();
  response.once("close", () => gone.abort());
  live.ready(gone.signal).then(
    (view) => {
      response.writeHead(200, { ...HEADERS, "content-type": JSON_TYPE });
      response.end(JSON.stringify(view));
    },
    () => {
      if (!gone.signal.aborted)
        refuse(response, 500, "Tracker couldn't answer. Reload the page.");
    },
  );
}

/**
 * The number of the view, at once and after each change. A reader that doesn't
 * keep up gets no queue: while the connection is full only the newest number is
 * kept, and sent when it drains.
 */
function sendChanges(response: ServerResponse, live: Live): void {
  let full = false;
  let newest = live.current().number;
  let sent: number | null = null;
  const send = (): void => {
    if (full || newest === sent) return;
    sent = newest;
    full = !response.write(`data: ${newest}\n\n`);
    if (full)
      response.once("drain", () => {
        full = false;
        send();
      });
  };
  response.writeHead(200, {
    ...HEADERS,
    "content-type": "text/event-stream",
  });
  send();
  const close = live.subscribe((number) => {
    newest = number;
    send();
  });
  response.once("close", close);
}

/** True when the request was for an address under `/api`, and is answered. */
export function handleApi(
  request: IncomingMessage,
  response: ServerResponse,
  live: Live,
): boolean {
  let path: string;
  try {
    path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return false;
  }
  if (path !== "/api" && !path.startsWith("/api/")) return false;

  if (request.headers["sec-fetch-site"] !== "same-origin") {
    refuse(response, 403, "Only Tracker's own page can use this address.");
    return true;
  }
  if (path !== "/api/view" && path !== "/api/changes") {
    refuse(response, 404, "There's nothing at this address.");
    return true;
  }
  if (request.method !== "GET") {
    refuse(response, 405, "This address only answers GET.", { allow: "GET" });
  } else if (path === "/api/view") {
    sendView(response, live);
  } else {
    sendChanges(response, live);
  }
  return true;
}
