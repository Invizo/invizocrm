# Contributing

## Set up

Follow "Work on the code" in the README. Tests use the database `invizocrm_test`, which is created on the first run.

## Before you propose a change

```bash
pnpm check && pnpm test
```

- One change per pull request, with a test that fails without it.
- Screens follow [DESIGN.md](DESIGN.md), including its four checks.
- A new table with a `workspaceId` needs `SELECT separate_workspaces();` at the end of its migration. A test fails when it is missing.
- Read data through `workspaceDb` or `workspaceTx`. `systemDb` sees every workspace and is only for sign-in, the worker and public addresses.
- Read settings through `settings()`, not `process.env`.

## What may not be in the repository

- Code, text, translations or graphics from EspoCRM, or files from paid templates.
- Keys, passwords, customer data or addresses of real people. Use `example.com` in examples.
- Packages whose license does not fit AGPL-3.0. `pnpm check:licenses` names them.

Put words that must never appear, such as customer names, in `.private-words`, one per line. Git ignores that file and `pnpm check:secrets` reads it.

## Report a security problem

See [SECURITY.md](SECURITY.md). Please do not open a public issue for it.
