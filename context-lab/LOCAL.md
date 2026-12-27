# Local handoff for Docmost

Read CLOUD.md. The native changes are two regression tests. Across six comparable public pages the rendered HTML supplied no additional descriptions. Find a reproducible gain before wiring Context.dev into Nest and the editor. Confirm the preview stays private to the authorized action. The contributor must handle the CLA.

~~~sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm --filter @docmost/editor-ext build
node --test context-lab/preview-policy.test.mjs
(cd apps/server && node_modules/.bin/jest --runInBand integrations/link-preview integrations/outbound)
(cd apps/client && node_modules/.bin/vitest run --maxWorkers=2 link-preview link-paste-menu)
(cd apps/server && node ../../context-lab/docmost-http.cjs)
~~~

The earlier run passed 360 Jest and 72 Vitest cases. The HTTP exercise uses injected dependencies. For an optional external comparison review the fixed public destinations and run `node --import tsx context-lab/docmost-compare.cjs --live`. This uses the keyless endpoint. A live authenticated browser flow remains to be tested.
