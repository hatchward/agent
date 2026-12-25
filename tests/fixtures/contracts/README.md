# Contract fixtures

Copied from [hatchward/core](https://github.com/hatchward/core) at commit
`39097d252d5a76c10fdc175076b1c317a702d5a1`. Don't edit them here: copy them again
from core and update the commit.

- `runner-learn-interface.json`: `packages/contracts/fixtures/v1/runner-learn-interface.json`, unchanged.
- `learn-result.schema.json`: the `learn*` entries of `$defs` in
  `packages/contracts/schemas/v1/assignment-event.schema.json` (`LearnResultFileV1` and what it
  references), unchanged apart from formatting, under a root `$ref` to `learnResultFile`.
