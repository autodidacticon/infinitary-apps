`inf:integrations:rules` sets every action of one MCP server to Always allow, Asks you, or Always allow for reads and Asks you for the rest.
Actions switched Off stay Off, and an Always allow of an editable local server needs the same `runsRevision` as `inf:integrations:rule`.
An MCP row of the integrations view carries the optional `actionsRevision`, a digest of its on actions as the view lists them.
The fifth argument `seen` is that digest, and an Always allow or reads that omits it or differs from the server's current actions is refused with nothing saved.
An older home lacks the request, so a view draws no Every action line then.
