import { expect, test } from "bun:test";

import { isSecurityLabel, statusToken } from "../src/application/issues.ts";
import { isTerminalStatus } from "../src/application/overview.ts";
import { clientScript } from "../src/server/render.ts";

/** A minimal DOM stub, just enough to execute the real served client script. */
class StubElement {
  hidden = false;
  value = "";
  checked = false;
  textContent = "";
  readonly dataset: Record<string, string>;
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Array<() => void>>();

  constructor(dataset: Record<string, string> = {}) {
    this.dataset = dataset;
  }

  addEventListener(type: string, listener: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

class StubDocument {
  private readonly byId = new Map<string, StubElement>();
  readonly nav: readonly StubElement[];

  constructor(private readonly rows: readonly StubElement[]) {
    for (const id of [
      "view-overview",
      "view-issues",
      "view-release",
      "q",
      "status",
      "sec",
      "more",
      "count",
    ]) {
      this.byId.set(id, new StubElement());
    }
    const status = this.byId.get("status");
    if (status !== undefined) status.value = "open";
    this.nav = [
      new StubElement({ view: "overview" }),
      new StubElement({ view: "issues" }),
      new StubElement({ view: "release" }),
    ];
  }

  getElementById(id: string): StubElement | null {
    return this.byId.get(id) ?? null;
  }

  querySelectorAll(selector: string): readonly StubElement[] {
    if (selector === "[data-view]") return this.nav;
    if (selector === "#issues-table tbody tr[data-id]") return this.rows;
    return [];
  }
}

function row(task: {
  id: string;
  title: string;
  status?: string;
  labels?: string[];
}): StubElement {
  const status = task.status ?? "To Do";
  const labels = task.labels ?? [];
  return new StubElement({
    id: task.id.toLowerCase(),
    title: task.title.toLowerCase(),
    labels: labels.join(" ").toLowerCase(),
    status: statusToken(status),
    terminal: String(isTerminalStatus(status)),
    security: String(isSecurityLabel(labels)),
  });
}

function runClient(rows: readonly StubElement[]) {
  const document = new StubDocument(rows);
  new Function("document", clientScript)(document);
  const get = (id: string): StubElement => {
    const element = document.getElementById(id);
    if (element === null) throw new Error(`missing ${id}`);
    return element;
  };
  const q = get("q");
  return {
    q,
    status: get("status"),
    sec: get("sec"),
    more: get("more"),
    count: get("count"),
    view: (name: string) => get(`view-${name}`),
    button: (name: string) => {
      const button = document.nav.find((entry) => entry.dataset.view === name);
      if (button === undefined) throw new Error(`missing ${name} button`);
      return button;
    },
    search(value: string) {
      q.value = value;
      q.fire("input");
    },
  };
}

test("the default status filter shows open rows and hides terminal ones", () => {
  const open = row({ id: "OTRK-1", title: "Open" });
  const done = row({ id: "OTRK-2", title: "Done", status: "Done" });
  runClient([open, done]);
  expect(open.hidden).toBe(false);
  expect(done.hidden).toBe(true);
});

test("search does not match across field boundaries ('1 fix')", () => {
  const boundary = row({ id: "OTRK-1", title: "Fix the bug" });
  const inside = row({ id: "OTRK-9", title: "Resolve 1 fix in the parser" });
  const client = runClient([boundary, inside]);
  client.search("1 fix");
  expect(boundary.hidden).toBe(true);
  expect(inside.hidden).toBe(false);
});

test("search is case-insensitive over id, title and labels", () => {
  const byId = row({ id: "OTRK-17", title: "Something" });
  const byTitle = row({ id: "OTRK-18", title: "Widget repair" });
  const byLabel = row({ id: "OTRK-19", title: "Other", labels: ["Backend"] });
  const client = runClient([byId, byTitle, byLabel]);
  client.search("otrk-17");
  expect(byId.hidden).toBe(false);
  expect(byTitle.hidden).toBe(true);
  client.search("WIDGET");
  expect(byTitle.hidden).toBe(false);
  expect(byId.hidden).toBe(true);
  client.search("backend");
  expect(byLabel.hidden).toBe(false);
});

test("the status filter selects the requested bucket", () => {
  const todo = row({ id: "OTRK-1", title: "a", status: "To Do" });
  const done = row({ id: "OTRK-2", title: "b", status: "Done" });
  const client = runClient([todo, done]);
  client.status.value = "Done";
  client.status.fire("change");
  expect(todo.hidden).toBe(true);
  expect(done.hidden).toBe(false);
  client.status.value = "all";
  client.status.fire("change");
  expect(todo.hidden).toBe(false);
  expect(done.hidden).toBe(false);
});

test("security-only shows security and consent rows", () => {
  const security = row({ id: "OTRK-1", title: "a", labels: ["security"] });
  const consent = row({ id: "OTRK-2", title: "b", labels: ["consent"] });
  const other = row({ id: "OTRK-3", title: "c", labels: ["docs"] });
  const client = runClient([security, consent, other]);
  client.sec.checked = true;
  client.sec.fire("change");
  expect(security.hidden).toBe(false);
  expect(consent.hidden).toBe(false);
  expect(other.hidden).toBe(true);
});

test("100 rows are shown, and 200 more per action", () => {
  const rows = Array.from({ length: 150 }, (_, index) =>
    row({ id: `OTRK-${index + 1}`, title: `Task ${index + 1}` }),
  );
  const client = runClient(rows);
  expect(rows.slice(0, 100).every((entry) => entry.hidden === false)).toBe(
    true,
  );
  expect(rows.slice(100).every((entry) => entry.hidden === true)).toBe(true);
  expect(client.more.hidden).toBe(false);
  client.more.fire("click");
  expect(rows.every((entry) => entry.hidden === false)).toBe(true);
  expect(client.more.hidden).toBe(true);
});

test("the nav switches to the Current release view (N7)", () => {
  const client = runClient([row({ id: "OTRK-1", title: "a" })]);
  expect(client.view("overview").hidden).toBe(false);
  expect(client.view("release").hidden).toBe(true);
  client.button("release").fire("click");
  expect(client.view("overview").hidden).toBe(true);
  expect(client.view("issues").hidden).toBe(true);
  expect(client.view("release").hidden).toBe(false);
  expect(client.button("release").attributes.get("aria-selected")).toBe("true");
});
