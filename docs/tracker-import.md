# Tracker import

An import brings a chosen epic,
project,
milestone,
cycle,
board,
sprint or saved view from Linear,
Jira Cloud or GitHub Projects,
with every upstream blocker the connection can read,
into a preview,
and files tasks and their waits only after the captain approves it (issue #3375).
Its code is `src/core/trackerImport/`; it files through the plan chain (`docs/task-graph.md`), so approval, `start_plan` and the task graph stay the only writers.

## Reading

- A reader (`TrackerReader`) has two reads, `select` and `blockedBy`, and no write.
  `linearReader` takes a GraphQL read that must be a `query`; `jiraReader` and `githubProjectsReader` take a `GetCall` that only makes GET requests.
  The calls come from the connection the captain already granted, so an import adds no sign-in and no broader scope.
- `traverse` reads the selection, then follows blocked-by links breadth first across every open issue it reaches, each stable issue id once.
  It exhausts every page of every read.
- A finished issue is recorded and its own blockers are not read: it blocks nothing.
- A branch that cannot be read to its end keeps its issue marked incomplete with a reason:
  `access-denied`,
  `unsupported-link` (a Linear relation type the reader does not know),
  `changed-mid-read` (a page's revision differs from the first page's),
  `cap-reached` (the issue limit,
  500,
  or 200 pages of one read) or `unreadable` (including a repeated page cursor).
- A selection that cannot be read throws `SelectionUnreadable`; nothing is previewed.
  A private GitHub project's refusal says that Projects data needs the opt-in read; the app's GitHub sign-in does not request `read:project`.

## Preview

`buildPreview` returns every issue with a standing, the directed links, the cycles and the incomplete branches.
Strongly connected components are cycles; the links inside one are left out, so a cycle is never drawn as a wait chain.

- runnable: nothing open blocks it and every branch above it was read.
- waiting: an open blocker, in the selection or outside it, holds it.
- held: it, or an open issue above it, is incomplete or in a cycle.
- done.

## Filing

`planImport` turns the preview and the tasks earlier imports filed (found by `importMarker`, which holds the tracker's stable id) into entries:

- each selected open issue is work, waiting on its open blockers;
- each open blocker outside the selection that work reaches is an outside wait (a task of kind `retrieval` that builds nothing;
  the work behind it waits on it until the captain closes it or a re-import reports it done);
- work that is itself incomplete or in a cycle also waits on a hold entry.
- `approval.waive` names issue ids whose standing the captain chose to proceed past; nothing waits on a waived issue and no entry is filed for a waived outside blocker.
- A re-import compares each entry's fingerprint (title, goal and the source ids it waits on) with the filed one: `unchanged` files nothing, `update` becomes a `PlanChange`, a new entry becomes a part.
  A filed task whose issue finished, or that this selection no longer reaches, is listed and left alone.

`toPlanChain` gives the plan card's parts and the changes.
Nothing writes back to the tracker and nothing polls it.

## Tests

`src/core/trackerImport/trackerImport.test.ts` runs the acceptance checks against an in-memory tracker:
a chain several levels outside the selection,
a shared blocker,
a cycle,
paginated,
unreadable,
changing and capped branches,
and a re-import.
`adapters.test.ts` checks each reader's mapping, paging and read-only calls with answers shaped like the services'.
