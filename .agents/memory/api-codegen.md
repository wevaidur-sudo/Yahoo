---
name: API codegen cleanup
description: Generated Orval client output can include trailing blank lines, and shared Zod barrels can collide when path and query params share a name.
---

Generated API files should be treated as source-controlled outputs: rerun codegen after OpenAPI changes, resolve export collisions in the barrel, and run the workspace typecheck plus diff whitespace check before finishing.

**Why:** The generator can produce valid TypeScript that still fails the workspace's strict export or whitespace checks.

**How to apply:** When adding an endpoint, use distinct parameter naming where possible and verify generated output with `pnpm run typecheck && git diff --check`.