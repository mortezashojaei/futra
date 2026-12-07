# Contributing

```bash
npm install
cp .env.example .env      # an RPC that serves getProgramAccounts (needed once, for World tests)
npm run check             # Biome, TypeScript, all tests
```

## Ground rules

- **Execute the program; don't model it.** If a number can come from running the production
  program, it must.
- **Log every synthetic input.** Direct writes go through `Fork.setAccount` or `Fork.patchAccount`
  with a `kind`. Signatures Futra cannot produce go through `impersonate`. Never write to
  `fork.vm` in library code.
- **I/O only when loading.** Methods that talk to mainnet are async and go through `Fork.query`.
  Everything else stays synchronous and deterministic.
- **Prove refusals as well as successes.** Every adapter test suite includes cases where the
  program says no.
- **Keep the schema the source of truth.** After changing `src/scenario/schema.ts`, run
  `npm run schema` and commit `schema/scenario.schema.json`. A test fails if they drift.

## Tests

| Kind | Where | Network |
|---|---|---|
| Unit | `test/unit` | Never |
| Integration | `test/integration` | First run only. It caches snapshots in `.futra/`, which is gitignored. |

Delete `.futra/` to re-fork current mainnet state. Set `FUTRA_SKIP_NETWORK=1` to skip suites
that have no cached snapshot.

## Releasing

1. Bump `version` in `package.json` and add a section to `CHANGELOG.md`.
2. Commit, tag `vX.Y.Z`, and push the tag. The release workflow checks, builds and publishes to npm
   with provenance.
