import { planPartsSchema } from "@shared/planParts";
import { describe, expect, it } from "vitest";
import {
  BranchUnreadable,
  buildPreview,
  type FiledImport,
  type IssuePage,
  importMarker,
  planImport,
  renderPreview,
  type SourceIssue,
  sourceId,
  type TrackerReader,
  toPlanChain,
  traverse,
} from "./index";

// Intent: GitHub issue #3375, "Import a tracker selection with all upstream blockers, preview first".
// The tracker below is disposable: a small in-memory issue graph a reader serves in pages of two.

type Spec = {
  issues: Record<string, { title?: string; done?: boolean }>;
  /** blocker ids by issue id */
  blockedBy: Record<string, string[]>;
  selection: string[];
  unreadable?: Record<string, "access-denied" | "unreadable">;
  /** Issues whose revision changes on the second page. */
  changing?: string[];
};

function issue(spec: Spec, id: string): SourceIssue {
  return {
    id,
    key: id.toUpperCase(),
    title: spec.issues[id]?.title ?? `Title ${id}`,
    done: spec.issues[id]?.done ?? false,
  };
}

function paged(
  items: SourceIssue[],
  cursor: string | undefined,
  revision?: (page: number) => string,
): IssuePage {
  const at = Number(cursor ?? 0);
  const next = at + 2 < items.length ? String(at + 2) : undefined;
  return { issues: items.slice(at, at + 2), next, revision: revision?.(at / 2) };
}

function reader(spec: Spec, calls: string[] = []): TrackerReader {
  return {
    tracker: "linear",
    async select(cursor) {
      calls.push(`select ${cursor ?? ""}`);
      return paged(
        spec.selection.map((id) => issue(spec, id)),
        cursor,
      );
    },
    async blockedBy(id, cursor) {
      calls.push(`blockedBy ${id} ${cursor ?? ""}`);
      const failure = spec.unreadable?.[id];
      if (failure) throw new BranchUnreadable(failure, `${id} refused`);
      return paged(
        (spec.blockedBy[id] ?? []).map((b) => issue(spec, b)),
        cursor,
        spec.changing?.includes(id) ? (page) => `r${page}` : undefined,
      );
    },
  };
}

const none = new Map<string, FiledImport>();

describe("a chain several levels outside the selection", () => {
  const spec: Spec = {
    issues: {},
    selection: ["a"],
    blockedBy: { a: ["b"], b: ["c"], c: ["d"], d: ["e"] },
  };

  it("finds the deepest blocker and shows each wait in the preview", async () => {
    const preview = buildPreview(await traverse(reader(spec)));
    expect(preview.nodes.map((n) => n.id).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(preview.links).toEqual(
      expect.arrayContaining([
        { id: "a", on: "b" },
        { id: "d", on: "e" },
      ]),
    );
    const standing = Object.fromEntries(preview.nodes.map((n) => [n.id, n.standing]));
    expect(standing).toEqual({
      a: "waiting",
      b: "waiting",
      c: "waiting",
      d: "waiting",
      e: "runnable",
    });
    expect(preview.nodes.find((n) => n.id === "a")?.externalBlockers).toEqual(["b"]);
  });

  it("files the whole chain as directed waits, the deepest first", async () => {
    const plan = planImport(buildPreview(await traverse(reader(spec))), none);
    const { parts } = toPlanChain(plan);
    expect(planPartsSchema.safeParse(parts).success).toBe(true);
    const needs = Object.fromEntries(parts.map((p) => [p.id, p.needs.map((n) => n.on)]));
    expect(needs).toEqual({
      "import-a": ["import-b"],
      "import-b": ["import-c"],
      "import-c": ["import-d"],
      "import-d": ["import-e"],
      "import-e": [],
    });
    expect(parts.find((p) => p.id === "import-a")?.kind).toBe("implement");
    expect(parts.find((p) => p.id === "import-b")?.kind).toBe("retrieval");
  });
});

describe("a blocker shared by two selected issues", () => {
  const spec: Spec = {
    issues: {},
    selection: ["a", "b"],
    blockedBy: { a: ["shared"], b: ["shared"], shared: [] },
  };

  it("appears once, with both dependents waiting on it", async () => {
    const calls: string[] = [];
    const graph = await traverse(reader(spec, calls));
    expect(calls.filter((c) => c.startsWith("blockedBy shared"))).toHaveLength(1);
    const preview = buildPreview(graph);
    expect(preview.nodes.filter((n) => n.id === "shared")).toHaveLength(1);
    expect(
      preview.links
        .filter((l) => l.on === "shared")
        .map((l) => l.id)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(
      toPlanChain(planImport(preview, none)).parts.filter((p) => p.title.includes("SHARED")),
    ).toHaveLength(1);
  });
});

describe("a cycle", () => {
  const spec: Spec = {
    issues: {},
    selection: ["a", "z"],
    blockedBy: { a: ["b"], b: ["c"], c: ["a"], z: ["a"] },
  };

  it("is reported and its work is held, not shown as a runnable wait chain", async () => {
    const preview = buildPreview(await traverse(reader(spec)));
    expect(preview.cycles).toEqual([["a", "b", "c"]]);
    expect(
      preview.links.filter((l) => ["a", "b", "c"].includes(l.id) && ["a", "b", "c"].includes(l.on)),
    ).toEqual([]);
    expect(Object.fromEntries(preview.nodes.map((n) => [n.id, n.standing]))).toEqual({
      a: "held",
      b: "held",
      c: "held",
      z: "held",
    });
    expect(renderPreview(preview)).toContain("Cycle: A -> B -> C");
  });

  it("files each cyclic work with a hold until the captain proceeds anyway", async () => {
    const preview = buildPreview(await traverse(reader(spec)));
    const held = toPlanChain(planImport(preview, none)).parts;
    expect(planPartsSchema.safeParse(held).success).toBe(true);
    expect(held.find((p) => p.id === "import-a")?.needs.map((n) => n.on)).toEqual(["hold-a"]);
    expect(held.find((p) => p.id === "import-z")?.needs.map((n) => n.on)).toEqual(["import-a"]);
    const waived = toPlanChain(planImport(preview, none, { waive: ["a", "b", "c"] })).parts;
    expect(waived.some((p) => p.id.startsWith("hold-"))).toBe(false);
    expect(waived.find((p) => p.id === "import-a")?.needs).toEqual([]);
  });
});

describe("a paginated branch", () => {
  it("is read to the end, every page", async () => {
    const spec: Spec = {
      issues: {},
      selection: ["a", "b", "c", "d", "e"],
      blockedBy: { a: ["p1", "p2", "p3", "p4", "p5"] },
    };
    const graph = await traverse(reader(spec));
    expect(graph.selection).toEqual(["a", "b", "c", "d", "e"]);
    expect(graph.nodes.get("a")?.blockedBy).toEqual(["p1", "p2", "p3", "p4", "p5"]);
  });
});

describe("a branch that cannot be read", () => {
  const spec: Spec = {
    issues: {},
    selection: ["a", "ok"],
    blockedBy: { a: ["hidden"], hidden: ["secret"], ok: [] },
    unreadable: { hidden: "access-denied" },
  };

  it("is marked incomplete and its dependents are held", async () => {
    const preview = buildPreview(await traverse(reader(spec)));
    expect(preview.incomplete).toEqual([
      { id: "hidden", reason: "access-denied", detail: "hidden refused" },
    ]);
    expect(preview.nodes.find((n) => n.id === "a")).toMatchObject({
      standing: "held",
      heldBy: ["hidden"],
    });
    expect(preview.nodes.find((n) => n.id === "ok")?.standing).toBe("runnable");
    expect(preview.nodes.some((n) => n.id === "secret")).toBe(false);
  });

  it("keeps the dependent waiting on the unreadable blocker until the captain waives it", async () => {
    const preview = buildPreview(await traverse(reader(spec)));
    const kept = toPlanChain(planImport(preview, none)).parts;
    expect(kept.find((p) => p.id === "import-a")?.needs.map((n) => n.on)).toEqual([
      "import-hidden",
    ]);
    const waived = toPlanChain(planImport(preview, none, { waive: ["hidden"] })).parts;
    expect(waived.find((p) => p.id === "import-a")?.needs).toEqual([]);
    expect(waived.some((p) => p.id === "import-hidden")).toBe(false);
  });

  it("marks a selected issue that cannot be read as work with its own hold", async () => {
    const own: Spec = {
      issues: {},
      selection: ["a"],
      blockedBy: {},
      unreadable: { a: "unreadable" },
    };
    const parts = toPlanChain(planImport(buildPreview(await traverse(reader(own))), none)).parts;
    expect(parts.find((p) => p.id === "import-a")?.needs.map((n) => n.on)).toEqual(["hold-a"]);
  });

  it("marks an issue that changed while its pages were read as incomplete", async () => {
    const changing: Spec = {
      issues: {},
      selection: ["a"],
      blockedBy: { a: ["b", "c", "d"] },
      changing: ["a"],
    };
    const preview = buildPreview(await traverse(reader(changing)));
    expect(preview.nodes.find((n) => n.id === "a")?.incomplete?.reason).toBe("changed-mid-read");
    expect(preview.nodes.find((n) => n.id === "a")?.standing).toBe("held");
  });

  it("marks the frontier incomplete when the issue cap is reached", async () => {
    const long: Spec = {
      issues: {},
      selection: ["a"],
      blockedBy: { a: ["b"], b: ["c"], c: ["d"], d: ["e"] },
    };
    const preview = buildPreview(await traverse(reader(long), { maxIssues: 3 }));
    expect(preview.incomplete).toEqual([
      { id: "d", reason: "cap-reached", detail: "the 3 issue limit was reached" },
    ]);
    expect(preview.nodes.find((n) => n.id === "a")?.standing).toBe("held");
  });

  it("stops a tracker that repeats a page cursor", async () => {
    const looping: TrackerReader = {
      tracker: "linear",
      select: async () => ({ issues: [issue({ issues: {}, blockedBy: {}, selection: [] }, "a")] }),
      blockedBy: async () => ({ issues: [], next: "same" }),
    };
    const preview = buildPreview(await traverse(looping));
    expect(preview.nodes[0]?.incomplete?.detail).toBe("the tracker repeated a page cursor");
  });
});

describe("finished blockers", () => {
  it("are shown but not followed and hold nothing", async () => {
    const spec: Spec = {
      issues: { b: { done: true } },
      selection: ["a"],
      blockedBy: { a: ["b"], b: ["c"] },
    };
    const calls: string[] = [];
    const preview = buildPreview(await traverse(reader(spec, calls)));
    expect(calls.some((c) => c.startsWith("blockedBy b"))).toBe(false);
    expect(preview.nodes.find((n) => n.id === "a")?.standing).toBe("runnable");
    expect(toPlanChain(planImport(preview, none)).parts.map((p) => p.id)).toEqual(["import-a"]);
  });
});

describe("re-importing the same selection", () => {
  const spec: Spec = {
    issues: {},
    selection: ["a", "b"],
    blockedBy: { a: ["x"], b: ["x"], x: [] },
  };

  function filedFrom(plan: ReturnType<typeof planImport>): Map<string, FiledImport> {
    return new Map(
      plan.entries.map((e, i) => [
        e.sourceId,
        { task: `INA-${i + 1}`, fingerprint: e.fingerprint },
      ]),
    );
  }

  it("creates no duplicate and files nothing when nothing changed", async () => {
    const first = planImport(buildPreview(await traverse(reader(spec))), none);
    expect(first.entries.every((e) => e.action === "create")).toBe(true);
    const second = planImport(buildPreview(await traverse(reader(spec))), filedFrom(first));
    expect(second.entries.map((e) => e.action)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect(toPlanChain(second)).toEqual({ parts: [], updates: [] });
  });

  it("updates a changed issue in place and names filed tasks in later waits", async () => {
    const first = planImport(buildPreview(await traverse(reader(spec))), none);
    const filed = filedFrom(first);
    filed.delete(sourceId("linear", "b"));
    const renamed: Spec = { ...spec, issues: { x: { title: "Renamed upstream" } } };
    const second = planImport(buildPreview(await traverse(reader(renamed))), filed);
    const chain = toPlanChain(second);
    expect(chain.updates).toHaveLength(1);
    expect(chain.updates[0]).toMatchObject({ title: expect.stringContaining("Renamed upstream") });
    expect(chain.parts.map((p) => p.id)).toEqual(["import-b"]);
    const xTask = filed.get(sourceId("linear", "x"))?.task;
    expect(chain.parts[0]?.needs.map((n) => n.on)).toEqual([xTask]);
  });

  it("leaves a blocker that finished and one no longer reached for the captain, never dropping them", async () => {
    const first = planImport(buildPreview(await traverse(reader(spec))), none);
    const filed = filedFrom(first);
    filed.set(sourceId("linear", "gone"), { task: "INA-9", fingerprint: "f" });
    const finished: Spec = { ...spec, issues: { x: { done: true } } };
    const second = planImport(buildPreview(await traverse(reader(finished))), filed);
    expect(second.finishedUpstream).toEqual([sourceId("linear", "x")]);
    expect(second.notReached).toEqual([sourceId("linear", "gone")]);
    expect(toPlanChain(second).parts).toEqual([]);
  });

  it("marks each filed task by the tracker's stable id", () => {
    expect(importMarker(sourceId("jira", "10001"))).toBe("tracker-import:jira:10001");
  });
});
