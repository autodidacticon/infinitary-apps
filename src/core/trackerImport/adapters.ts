import {
  BranchUnreadable,
  type IssuePage,
  SelectionUnreadable,
  type SourceIssue,
  type TrackerReader,
} from "./model";

/**
 * The three trackers' readers (docs/tracker-import.md, "Readers"). Each is
 * built over a call that can only read: `GetCall` makes a GET and nothing
 * else, and `GraphqlRead` takes a query string that must start with `query`,
 * so no reader has a way to change the tracker. The caller supplies the
 * calls through the connection the captain already granted
 * (`IntegrationsService`), so no reader brings a sign-in or reads more than
 * that connection grants.
 */

export type HttpAnswer = {
  status: number;
  body: unknown;
  /** The path of the next page when the service sent one (a `Link: rel="next"` header). */
  next?: string | undefined;
};
export type GetCall = (path: string) => Promise<HttpAnswer>;
export type GraphqlAnswer = {
  data?: unknown;
  errors?: Array<{ message?: string; extensions?: { code?: string; type?: string } }>;
};
export type GraphqlRead = (
  query: string,
  variables: Record<string, unknown>,
) => Promise<GraphqlAnswer>;

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

/** A refused status becomes the branch's reason; a good one returns the body. */
function ok(answer: HttpAnswer, what: string): unknown {
  if (answer.status >= 200 && answer.status < 300) return answer.body;
  if (answer.status === 401 || answer.status === 403 || answer.status === 404)
    // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
    throw new BranchUnreadable("access-denied", `${what} answered ${answer.status}`);
  // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
  throw new BranchUnreadable("unreadable", `${what} answered ${answer.status}`);
}

function selectionOk(answer: HttpAnswer, what: string, hint = ""): unknown {
  try {
    return ok(answer, what);
  } catch (error) {
    throw new SelectionUnreadable(`${(error as Error).message}${hint}`);
  }
}

// ---------------------------------------------------------------- Linear

export type LinearSelection =
  | { kind: "project"; id: string }
  | { kind: "cycle"; id: string }
  | { kind: "milestone"; id: string };

// i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
const LINEAR_ISSUE = "id identifier title url updatedAt state { type }";
const LINEAR_DONE = new Set(["completed", "canceled"]);
// Relation types that carry no wait; any other type than `blocks` is reported, never guessed.
const LINEAR_PLAIN = new Set(["related", "similar", "duplicate"]);

function linearIssue(node: unknown): SourceIssue {
  const n = obj(node);
  return {
    id: text(n.id),
    key: text(n.identifier) || text(n.id),
    title: text(n.title),
    url: text(n.url) || undefined,
    done: LINEAR_DONE.has(text(obj(n.state).type)),
  };
}

function graphqlData(answer: GraphqlAnswer, selection: boolean): Record<string, unknown> {
  const first = answer.errors?.[0];
  if (first) {
    const code = `${first.extensions?.code ?? ""}${first.extensions?.type ?? ""}`.toLowerCase();
    const denied =
      code.includes("forbidden") ||
      code.includes("authentication") ||
      code.includes("authorization");
    // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
    const message = first.message ?? "Linear refused the read";
    if (selection) throw new SelectionUnreadable(message);
    throw new BranchUnreadable(denied ? "access-denied" : "unreadable", message);
  }
  return obj(answer.data);
}

export function linearReader(read: GraphqlRead, selection: LinearSelection): TrackerReader {
  const edge = { project: "project", cycle: "cycle", milestone: "projectMilestone" }[
    selection.kind
  ];
  return {
    tracker: "linear",
    async select(cursor) {
      const query = `query($id: String!, $after: String) { ${edge}(id: $id) { issues(first: 100, after: $after) { nodes { ${LINEAR_ISSUE} } pageInfo { hasNextPage endCursor } } } }`;
      const data = graphqlData(
        await read(query, { id: selection.id, after: cursor ?? null }),
        true,
      );
      const issues = obj(obj(data[edge]).issues);
      if (!data[edge])
        throw new SelectionUnreadable(
          // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
          `Linear ${selection.kind} ${selection.id} was not found or not readable`,
        );
      return { issues: list(issues.nodes).map(linearIssue), next: nextCursor(issues.pageInfo) };
    },
    async blockedBy(id, cursor): Promise<IssuePage> {
      const query = `query($id: String!, $after: String) { issue(id: $id) { updatedAt inverseRelations(first: 100, after: $after) { nodes { type issue { ${LINEAR_ISSUE} } } pageInfo { hasNextPage endCursor } } } }`;
      const data = graphqlData(await read(query, { id, after: cursor ?? null }), false);
      const issue = obj(data.issue);
      if (!data.issue)
        // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
        throw new BranchUnreadable("access-denied", `Linear issue ${id} is not readable`);
      const relations = obj(issue.inverseRelations);
      const blockers: SourceIssue[] = [];
      for (const raw of list(relations.nodes)) {
        const relation = obj(raw);
        const type = text(relation.type);
        if (type === "blocks") blockers.push(linearIssue(relation.issue));
        else if (!LINEAR_PLAIN.has(type))
          throw new BranchUnreadable(
            "unsupported-link",
            // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
            `Linear relation type ${type || "unknown"}`,
          );
      }
      return {
        issues: blockers,
        next: nextCursor(relations.pageInfo),
        revision: text(issue.updatedAt),
      };
    },
  };
}

function nextCursor(pageInfo: unknown): string | undefined {
  const info = obj(pageInfo);
  return info.hasNextPage === true && text(info.endCursor) ? text(info.endCursor) : undefined;
}

// ------------------------------------------------------------------ Jira

export type JiraSelection =
  | { kind: "jql"; jql: string }
  | { kind: "board"; id: string }
  | { kind: "sprint"; id: string };

const JIRA_FIELDS = "summary,status";
const BLOCKED_BY = /is blocked by|depends on/i;

function jiraIssue(raw: unknown, site: string): SourceIssue {
  const n = obj(raw);
  const fields = obj(n.fields);
  const key = text(n.key);
  return {
    id: text(n.id) || key,
    key,
    title: text(fields.summary),
    url: key && site ? `${site}/browse/${key}` : undefined,
    done: text(obj(obj(fields.status).statusCategory).key) === "done",
  };
}

export function jiraReader(get: GetCall, selection: JiraSelection, site = ""): TrackerReader {
  return {
    tracker: "jira",
    async select(cursor) {
      if (selection.kind === "jql") {
        const path = `/rest/api/3/search/jql?jql=${encodeURIComponent(selection.jql)}&fields=${JIRA_FIELDS}&maxResults=100${cursor ? `&nextPageToken=${encodeURIComponent(cursor)}` : ""}`;
        // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
        const body = obj(selectionOk(await get(path), "Jira search"));
        return {
          issues: list(body.issues).map((i) => jiraIssue(i, site)),
          next: text(body.nextPageToken) || undefined,
        };
      }
      const start = Number(cursor ?? 0);
      const path = `/rest/agile/1.0/${selection.kind}/${encodeURIComponent(selection.id)}/issue?fields=${JIRA_FIELDS}&maxResults=100&startAt=${start}`;
      // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
      const body = obj(selectionOk(await get(path), `Jira ${selection.kind}`));
      const issues = list(body.issues).map((i) => jiraIssue(i, site));
      const total = Number(body.total ?? 0);
      return {
        issues,
        next:
          issues.length > 0 && start + issues.length < total
            ? String(start + issues.length)
            : undefined,
      };
    },
    async blockedBy(id, cursor) {
      // Jira returns an issue's links whole, so there is only the first page.
      void cursor;
      const path = `/rest/api/3/issue/${encodeURIComponent(id)}?fields=issuelinks,updated,${JIRA_FIELDS}`;
      // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
      const body = obj(ok(await get(path), `Jira issue ${id}`));
      const blockers: SourceIssue[] = [];
      for (const raw of list(obj(body.fields).issuelinks)) {
        const link = obj(raw);
        const type = obj(link.type);
        if (link.inwardIssue && BLOCKED_BY.test(text(type.inward)))
          blockers.push(jiraIssue(link.inwardIssue, site));
        else if (link.outwardIssue && BLOCKED_BY.test(text(type.outward)))
          blockers.push(jiraIssue(link.outwardIssue, site));
      }
      return { issues: blockers };
    },
  };
}

// ------------------------------------------------------ GitHub Projects

export type GithubSelection = { owner: string; ownerKind: "orgs" | "users"; project: number };

type Place = { owner: string; repo: string; number: number };
const ISSUE_URL = /(?:repos\/|github\.com\/)([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)/;

function githubPlace(raw: Record<string, unknown>): Place | undefined {
  const match = ISSUE_URL.exec(text(raw.url) || text(raw.html_url) || text(raw.issue_url));
  return match
    ? { owner: match[1] as string, repo: match[2] as string, number: Number(match[3]) }
    : undefined;
}

/**
 * GitHub Projects reads items from the Projects REST endpoints and each
 * issue's blockers from the Issues dependencies endpoint. `read:project`
 * is not requested by the app's sign-in, so a private project's read is
 * refused and the preview says to opt in to Projects access.
 */
export function githubProjectsReader(get: GetCall, selection: GithubSelection): TrackerReader {
  const places = new Map<string, Place>();
  const issue = (raw: Record<string, unknown>): SourceIssue | undefined => {
    const place = githubPlace(raw);
    if (!place) return undefined;
    const id = text(raw.id) || `${place.owner}/${place.repo}#${place.number}`;
    places.set(id, place);
    return {
      id,
      key: `${place.owner}/${place.repo}#${place.number}`,
      title: text(raw.title),
      url: text(raw.html_url) || undefined,
      done: text(raw.state) === "closed",
    };
  };
  return {
    tracker: "github-projects",
    async select(cursor) {
      const path =
        cursor ??
        `/${selection.ownerKind}/${selection.owner}/projectsV2/${selection.project}/items?per_page=100`;
      const answer = await get(path);
      const hint =
        answer.status === 403 || answer.status === 404
          ? ". A private project needs the opt-in to read Projects data."
          : "";
      // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
      const items = list(selectionOk(answer, "GitHub project items", hint));
      const issues: SourceIssue[] = [];
      for (const item of items) {
        const content = obj(obj(item).content);
        const found = issue(content);
        if (found) issues.push(found);
      }
      return { issues, next: answer.next };
    },
    async blockedBy(id, cursor) {
      const place = places.get(id);
      if (!place)
        // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
        throw new BranchUnreadable("unreadable", `GitHub issue ${id} has no known repository`);
      const path =
        cursor ??
        `/repos/${place.owner}/${place.repo}/issues/${place.number}/dependencies/blocked_by?per_page=100`;
      const answer = await get(path);
      const blockers: SourceIssue[] = [];
      // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
      for (const raw of list(ok(answer, `GitHub issue ${id}`))) {
        const r = obj(raw);
        // The dependency answer names the repository by url or `repository_url`.
        const withUrl = githubPlace(r)
          ? r
          : { ...r, url: `${text(r.repository_url)}/issues/${text(r.number)}` };
        const found = issue(withUrl);
        if (found) blockers.push(found);
        else
          throw new BranchUnreadable(
            "unsupported-link",
            // i18n-exempt: refusal text served to the agent that previews the import, and GraphQL and request text sent to the tracker
            "a blocker GitHub did not name by repository",
          );
      }
      return { issues: blockers, next: answer.next };
    },
  };
}
