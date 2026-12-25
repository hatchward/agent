# Contract fixtures

Copied from [hatchward/core](https://github.com/hatchward/core) at commit
`bd25cd67a8511984f4022c1537c719c6f412f5f5`. Don't edit them here: copy them again
from core and update the commit.

- `runner-learn-interface.json`: `packages/contracts/fixtures/v1/runner-learn-interface.json`, unchanged.
- `learn-result.schema.json`: the `learn*` entries of `$defs` in
  `packages/contracts/schemas/v1/assignment-event.schema.json` (`LearnResultFileV1` and what it
  references), unchanged apart from formatting, under a root `$ref` to `learnResultFile`.
