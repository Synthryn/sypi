# Official extension packages

Official SyPi extensions live in one owning package per child directory under
two tiers:

- `core/` — the user-approved core set: the 11 ported legacy extensions plus
  the modern core workspace (budget, checkpoint, compaction, context,
  loopguard, redact, slashguard, plan, goal, hashline, notify, osc, scratch,
  stdin) and web, mcp, skills. These ship with the product.
- `optional/` — everything else: installable on demand through the catalog.

Each package uses the public extension API, owns its dependencies and tests,
and stays outside core runtime behavior. The root boundary gate rejects
undeclared package directories, imports that escape package ownership, and
direct access to root core modules.
