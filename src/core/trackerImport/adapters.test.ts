import { describe, expect, it } from "vitest";
import {
  buildPreview,
  type GraphqlRead,
  githubProjectsReader,
  type HttpAnswer,
  jiraReader,
  linearReader,
  SelectionUnreadable,
  traverse,
} from "./index";

// Intent: GitHub issue #3375 - one import over Linear, Jira Cloud and GitHub Projects, read-only,
// exhausting every page, with no write back to the tracker and no broader read than the connection grants.
// The answers below are shaped like each service's documented REST/GraphQL answers.

const lin = (id: string, type = "started") => ({
  id,
  identifier: id.toUpperCase(),
  title: `T ${id}`,
  url: `https://linear.app/x/${id}`,
  updatedAt: "t1",
  state: { type },
});

describe("the Linear reader", () => {
  it("reads blocks relations across pages and nothing but queries", async () => {
    const queries: string[] = [];
    const read: GraphqlRead = async (query, variables) => {
      queries.push(query);
      if (query.includes("project("))
        return {
          data: { project: { issues: { nodes: [lin("a")], pageInfo: { hasNextPage: false } } } },
        };
      const id = variables.id as string;
      if (id === "a") {
        const first = variables.after === null;
        return {
          data: {
            issue: {
              updatedAt: "t1",
              inverseRelations: {
                nodes: first
                  ? [
                      { type: "blocks", issue: lin("b") },
                      { type: "related", issue: lin("r") },
                    ]
                  : [{ type: "blocks", issue: lin("c", "completed") }],
                pageInfo: first ? { hasNextPage: true, endCursor: "p2" } : { hasNextPage: false },
              },
            },
          },
        };
      }
      return {
        data: {
          issue: {
            updatedAt: "t1",
            inverseRelations: { nodes: [], pageInfo: { hasNextPage: false } },
          },
        },
      };
    };
    const graph = await traverse(linearReader(read, { kind: "project", id: "p" }));
    expect(graph.nodes.get("a")?.blockedBy).toEqual(["b", "c"]);
    expect(graph.nodes.get("c")?.issue.done).toBe(true);
    expect(graph.nodes.has("r")).toBe(false);
    for (const q of queries) expect(q.trimStart().startsWith("query")).toBe(true);
    expect(queries.join(" ")).not.toMatch(/mutation/i);
  });

  it("reports an unknown relation type as an incomplete branch", async () => {
    const read: GraphqlRead = async (query) =>
      query.includes("project(")
        ? { data: { project: { issues: { nodes: [lin("a")], pageInfo: { hasNextPage: false } } } } }
        : {
            data: {
              issue: {
                updatedAt: "t",
                inverseRelations: {
                  nodes: [{ type: "gated", issue: lin("z") }],
                  pageInfo: { hasNextPage: false },
                },
              },
            },
          };
    const preview = buildPreview(await traverse(linearReader(read, { kind: "project", id: "p" })));
    expect(preview.incomplete[0]?.reason).toBe("unsupported-link");
    expect(preview.nodes[0]?.standing).toBe("held");
  });

  it("reads a forbidden issue as access denied", async () => {
    const read: GraphqlRead = async (query) =>
      query.includes("project(")
        ? { data: { project: { issues: { nodes: [lin("a")], pageInfo: { hasNextPage: false } } } } }
        : { errors: [{ message: "no", extensions: { type: "forbidden" } }] };
    const preview = buildPreview(await traverse(linearReader(read, { kind: "project", id: "p" })));
    expect(preview.incomplete[0]?.reason).toBe("access-denied");
  });
});

const jiraIssue = (key: string, category = "indeterminate", links: unknown[] = []) => ({
  id: key,
  key,
  fields: { summary: `S ${key}`, status: { statusCategory: { key: category } }, issuelinks: links },
});

describe("the Jira reader", () => {
  it("pages a saved filter and reads only the blocked-by side of Blocks links, with GET alone", async () => {
    const paths: string[] = [];
    const get = async (path: string): Promise<HttpAnswer> => {
      paths.push(path);
      if (path.startsWith("/rest/api/3/search/jql")) {
        return path.includes("nextPageToken=t2")
          ? { status: 200, body: { issues: [jiraIssue("P-2")] } }
          : { status: 200, body: { issues: [jiraIssue("P-1")], nextPageToken: "t2" } };
      }
      if (path.startsWith("/rest/api/3/issue/P-1"))
        return {
          status: 200,
          body: jiraIssue("P-1", "indeterminate", [
            {
              type: { name: "Blocks", inward: "is blocked by", outward: "blocks" },
              inwardIssue: jiraIssue("P-9"),
            },
            {
              type: { name: "Blocks", inward: "is blocked by", outward: "blocks" },
              outwardIssue: jiraIssue("P-7"),
            },
            {
              type: { name: "Relates", inward: "relates to", outward: "relates to" },
              inwardIssue: jiraIssue("P-8"),
            },
          ]),
        };
      return {
        status: 200,
        body: jiraIssue(path.split("/").pop()?.split("?")[0] ?? "", "indeterminate", []),
      };
    };
    const graph = await traverse(jiraReader(get, { kind: "jql", jql: "filter = 10" }));
    expect(graph.selection).toEqual(["P-1", "P-2"]);
    expect(graph.nodes.get("P-1")?.blockedBy).toEqual(["P-9"]);
    expect([...graph.nodes.values()].some((n) => n.issue.key === "P-9")).toBe(true);
    expect(
      [...graph.nodes.values()].some((n) => n.issue.key === "P-7" || n.issue.key === "P-8"),
    ).toBe(false);
    expect(paths.every((p) => p.startsWith("/rest/"))).toBe(true);
  });

  it("marks a 403 on an issue's links incomplete and a failed search unreadable", async () => {
    const denied = async (path: string): Promise<HttpAnswer> =>
      path.includes("/search/jql")
        ? { status: 200, body: { issues: [jiraIssue("P-1")] } }
        : { status: 403, body: {} };
    const preview = buildPreview(await traverse(jiraReader(denied, { kind: "jql", jql: "x" })));
    expect(preview.incomplete[0]?.reason).toBe("access-denied");
    await expect(
      traverse(jiraReader(async () => ({ status: 401, body: {} }), { kind: "board", id: "3" })),
    ).rejects.toThrow();
  });
});

const ghIssue = (n: number, repo = "o/r", state = "open") => ({
  id: 9000 + n,
  number: n,
  title: `Issue ${n}`,
  state,
  html_url: `https://github.com/${repo}/issues/${n}`,
  url: `https://api.github.com/repos/${repo}/issues/${n}`,
  repository_url: `https://api.github.com/repos/${repo}`,
});

describe("the GitHub Projects reader", () => {
  it("follows Link pages of project items and of blocked_by, GET only", async () => {
    const paths: string[] = [];
    const get = async (path: string): Promise<HttpAnswer> => {
      paths.push(path);
      if (path.startsWith("/orgs/acme/projectsV2/7/items"))
        return {
          status: 200,
          body: [{ content: ghIssue(1) }, { content: { id: 1, title: "draft" } }],
        };
      if (path.includes("/issues/1/dependencies/blocked_by") && !path.includes("page=2"))
        return {
          status: 200,
          body: [ghIssue(2, "o/other")],
          next: "/repos/o/r/issues/1/dependencies/blocked_by?per_page=100&page=2",
        };
      if (path.includes("page=2")) return { status: 200, body: [ghIssue(3, "o/r", "closed")] };
      return { status: 200, body: [] };
    };
    const graph = await traverse(
      githubProjectsReader(get, { owner: "acme", ownerKind: "orgs", project: 7 }),
    );
    expect(graph.selection).toEqual(["9001"]);
    expect(graph.nodes.get("9001")?.blockedBy).toEqual(["9002", "9003"]);
    expect(graph.nodes.get("9003")?.issue.done).toBe(true);
    expect(graph.nodes.get("9002")?.issue.key).toBe("o/other#2");
    expect(paths.some((p) => p.includes("/o/other/issues/2/dependencies"))).toBe(true);
  });

  it("says a private project needs the Projects opt-in when GitHub refuses", async () => {
    const reader = githubProjectsReader(async () => ({ status: 404, body: {} }), {
      owner: "acme",
      ownerKind: "orgs",
      project: 7,
    });
    await expect(traverse(reader)).rejects.toBeInstanceOf(Error);
    await expect(reader.select()).rejects.toThrow(/opt-in to read Projects data/);
    await expect(reader.select()).rejects.toBeInstanceOf(SelectionUnreadable);
  });
});
