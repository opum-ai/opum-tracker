import { expect, test } from "bun:test";

import type { CurrentRelease } from "../src/application/current-release.ts";
import { buildIssueRows } from "../src/application/issues.ts";
import type { LoadedRecord } from "../src/application/load-tracker.ts";
import { buildOverview } from "../src/application/overview.ts";
import { clientScript, renderPage } from "../src/server/render.ts";
import { noDecisions } from "./helpers/decisions.ts";
import { noPlanner } from "./helpers/planner.ts";
import { record } from "./helpers/records.ts";

const noRelease: CurrentRelease = {
  tag: null,
  tagVersion: null,
  commit: null,
  taggedAt: null,
  packageVersion: null,
  packageVersionUnreadable: false,
  candidate: null,
};

/** OTRK-7 item 7: the rows under test are parsed from the page the server
 * actually renders, not built from the TypeScript helpers, so the test
 * exercises the real markup (`data-*` attributes and escaping included). */
function html(records: readonly LoadedRecord[]): string {
  const loaded = {
    root: "/repo",
    kind: "legacy" as const,
    dataDirectory: ".quest",
    records,
  };
  return renderPage({
    overview: buildOverview(loaded, "opum-tracker"),
    issues: buildIssueRows(records),
    release: noRelease,
    decisions: noDecisions,
    planner: noPlanner,
  });
}

const namedEntities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
};

function decodeEntities(value: string): string {
  return value.replace(
    /&(amp|lt|gt|quot|#39|#x[0-9A-Fa-f]+);/g,
    (whole: string, entity: string) => {
      if (entity.startsWith("#x")) {
        return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
      }
      return namedEntities[entity] ?? whole;
    },
  );
}

function attributesOf(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const pattern = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
  let match = pattern.exec(tag);
  while (match !== null) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) {
      attributes[name] = decodeEntities(value);
    }
    match = pattern.exec(tag);
  }
  return attributes;
}

function datasetOf(attributes: Record<string, string>): Record<string, string> {
  const dataset: Record<string, string> = {};
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("data-")) dataset[name.slice("data-".length)] = value;
  }
  return dataset;
}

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

function rowsFromHtml(page: string): StubElement[] {
  const table = page.slice(page.indexOf('<table id="issues-table">'));
  const tags = table.match(/<tr data-id="[^"]*"[^>]*>/g) ?? [];
  return tags.map((tag) => {
    const element = new StubElement(datasetOf(attributesOf(tag)));
    element.hidden = /\shidden(?=[\s>])/.test(tag);
    return element;
  });
}

function navFromHtml(page: string): StubElement[] {
  const nav = page.slice(page.indexOf("<nav>"), page.indexOf("</nav>"));
  const tags = nav.match(/<button [^>]*data-view="[^"]*"[^>]*>/g) ?? [];
  return tags.map((tag) => new StubElement(datasetOf(attributesOf(tag))));
}

function viewIdsFromHtml(page: string): string[] {
  return [...page.matchAll(/<section id="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((id): id is string => id !== undefined);
}

class StubDocument {
  private readonly byId = new Map<string, StubElement>();

  constructor(
    private readonly rows: readonly StubElement[],
    private readonly nav: readonly StubElement[],
    viewIds: readonly string[],
  ) {
    for (const id of viewIds) this.byId.set(id, new StubElement());
    for (const id of ["q", "status", "sec", "more", "count"]) {
      this.byId.set(id, new StubElement());
    }
    const status = this.byId.get("status");
    if (status !== undefined) status.value = "open";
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

function runClient(records: readonly LoadedRecord[]) {
  const page = html(records);
  const rows = rowsFromHtml(page);
  const nav = navFromHtml(page);
  const document = new StubDocument(rows, nav, viewIdsFromHtml(page));
  new Function("document", clientScript)(document);
  const get = (id: string): StubElement => {
    const element = document.getElementById(id);
    if (element === null) throw new Error(`missing ${id}`);
    return element;
  };
  const q = get("q");
  return {
    page,
    rows,
    nav,
    q,
    status: get("status"),
    sec: get("sec"),
    more: get("more"),
    count: get("count"),
    view: (name: string) => get(`view-${name}`),
    button: (name: string) => {
      const button = nav.find((entry) => entry.dataset.view === name);
      if (button === undefined) throw new Error(`missing ${name} button`);
      return button;
    },
    search(value: string) {
      q.value = value;
      q.fire("input");
    },
  };
}

test("the parsed markup is the server's own rows and labels", () => {
  const records = [
    record({
      id: "OTRK-1",
      title: "Fix the <bug> & ship",
      labels: ["Backend", "a1", "fix"],
    }),
  ];
  const client = runClient(records);
  expect(client.rows).toHaveLength(1);
  expect(client.rows[0]?.dataset.title).toBe("fix the <bug> & ship");
  expect(client.rows[0]?.dataset.labels).toBe('["backend","a1","fix"]');
  expect(client.rows[0]?.dataset.status).toBe("todo");
});

test("the default status filter shows open rows and hides terminal ones", () => {
  const client = runClient([
    record({ id: "OTRK-1", title: "Open" }),
    record({ id: "OTRK-2", title: "Done", status: "Done" }),
  ]);
  expect(client.rows[0]?.hidden).toBe(false);
  expect(client.rows[1]?.hidden).toBe(true);
});

test("search does not match across label boundaries ('1 fix')", () => {
  const client = runClient([
    record({ id: "OTRK-1", title: "Tagged", labels: ["a1", "fix"] }),
    record({ id: "OTRK-9", title: "Resolve 1 fix in the parser" }),
  ]);
  client.search("1 fix");
  expect(client.rows[0]?.hidden).toBe(true);
  expect(client.rows[1]?.hidden).toBe(false);
  client.search("a1");
  expect(client.rows[0]?.hidden).toBe(false);
});

test("search is case-insensitive over id, title and labels", () => {
  const client = runClient([
    record({ id: "OTRK-17", title: "Something" }),
    record({ id: "OTRK-18", title: "Widget repair" }),
    record({ id: "OTRK-19", title: "Other", labels: ["Backend"] }),
  ]);
  client.search("otrk-17");
  expect(client.rows[0]?.hidden).toBe(false);
  expect(client.rows[1]?.hidden).toBe(true);
  client.search("WIDGET");
  expect(client.rows[1]?.hidden).toBe(false);
  expect(client.rows[0]?.hidden).toBe(true);
  client.search("backend");
  expect(client.rows[2]?.hidden).toBe(false);
});

test("the status filter selects the requested bucket", () => {
  const client = runClient([
    record({ id: "OTRK-1", title: "a", status: "To Do" }),
    record({ id: "OTRK-2", title: "b", status: "Done" }),
  ]);
  client.status.value = "Done";
  client.status.fire("change");
  expect(client.rows[0]?.hidden).toBe(true);
  expect(client.rows[1]?.hidden).toBe(false);
  client.status.value = "all";
  client.status.fire("change");
  expect(client.rows[0]?.hidden).toBe(false);
  expect(client.rows[1]?.hidden).toBe(false);
});

test("security-only shows security and consent rows", () => {
  const client = runClient([
    record({ id: "OTRK-1", title: "a", labels: ["security"] }),
    record({ id: "OTRK-2", title: "b", labels: ["consent"] }),
    record({ id: "OTRK-3", title: "c", labels: ["docs"] }),
  ]);
  client.sec.checked = true;
  client.sec.fire("change");
  expect(client.rows[0]?.hidden).toBe(false);
  expect(client.rows[1]?.hidden).toBe(false);
  expect(client.rows[2]?.hidden).toBe(true);
});

test("100 rows are shown, and 200 more per action", () => {
  const records = Array.from({ length: 150 }, (_, index) =>
    record({ id: `OTRK-${index + 1}`, title: `Task ${index + 1}` }),
  );
  const client = runClient(records);
  expect(client.rows.slice(0, 100).every((entry) => !entry.hidden)).toBe(true);
  expect(client.rows.slice(100).every((entry) => entry.hidden)).toBe(true);
  expect(client.more.hidden).toBe(false);
  client.more.fire("click");
  expect(client.rows.every((entry) => !entry.hidden)).toBe(true);
  expect(client.more.hidden).toBe(true);
});

test("the nav switches views, including Current release, Decisions and Planner", () => {
  const client = runClient([record({ id: "OTRK-1" })]);
  expect(client.view("overview").hidden).toBe(false);
  expect(client.view("issues").hidden).toBe(true);
  expect(client.view("release").hidden).toBe(true);
  expect(client.view("decisions").hidden).toBe(true);
  expect(client.view("planner").hidden).toBe(true);
  client.button("release").fire("click");
  expect(client.view("overview").hidden).toBe(true);
  expect(client.view("issues").hidden).toBe(true);
  expect(client.view("release").hidden).toBe(false);
  expect(client.button("release").attributes.get("aria-selected")).toBe("true");
  expect(client.button("overview").attributes.get("aria-selected")).toBe(
    "false",
  );
  client.button("decisions").fire("click");
  expect(client.view("release").hidden).toBe(true);
  expect(client.view("decisions").hidden).toBe(false);
  client.button("planner").fire("click");
  expect(client.view("decisions").hidden).toBe(true);
  expect(client.view("planner").hidden).toBe(false);
});
