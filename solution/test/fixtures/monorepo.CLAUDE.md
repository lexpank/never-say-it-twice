# Platform monorepo

Welcome! This file tells Claude how we work in this repo. Keep it short and current.

## Overview

The repo has three packages: `packages/web` (Next.js), `packages/api` (Fastify) and `packages/shared`.
We use **pnpm workspaces** and Turborepo. Node 20 is required.

## Commands

```sh
pnpm install
pnpm dev          # all packages
pnpm --filter web dev
pnpm test         # vitest
pnpm lint && pnpm typecheck
```

### Database

```sh
pnpm db:migrate
pnpm db:seed
```

## Rules

- Use pnpm for all installs. Never use npm or yarn, they break the lockfile.
- Run `pnpm install` after pulling.
- Tests use vitest. Put them next to the code as `*.test.ts`.
- Use `pnpm test --filter <pkg>` to test one package.
- Don't mock the database in integration tests; use the test container.
- Always write tests for new features.
- Don't write tests for generated code in `packages/api/src/generated/`.
- Never commit directly to `main`.
- Never push to main.
- Commit messages follow Conventional Commits (`feat:`, `fix:`, `chore:`).
- Keep PRs under 400 lines when possible.

## Style ✨

- TypeScript strict mode everywhere.
- Never use `any`; use `unknown` and narrow.
- Use TypeScript for all new files, including scripts.
- Indent with 2 spaces.
- Prefer named exports.
- Avoid default exports.
- Use `zod` for runtime validation at API boundaries.
- Use the logger from `packages/shared/src/log.ts`, never `console.log`.
- Don't leave `console.log` calls in committed code.

## API

1. Every endpoint has a zod schema in `packages/api/src/schemas/`.
2. Return errors as `{ error: { code, message } }`.
3. Use REST for public endpoints.
4. The internal admin API uses GraphQL (see `packages/api/src/graphql/`).

## Web

- Use function components with hooks.
- Use Tailwind for styling; no CSS modules.
- Put shared UI in `packages/web/src/components/ui/`.
- Server components by default; add `"use client"` only when needed.

## Deploy

- Deploy via GitHub Actions only. Never deploy from your laptop.
- Staging deploys on every merge to `main`.
- Production deploys are manual approvals in the Actions tab.

## Temporary

- Until the 2026-12-15 release, don't touch the billing module.
- The search feature is temporarily disabled behind `FEATURE_SEARCH`.


### Service 1

- Service 1 lives in `packages/svc1/` and owns its own migrations.
- Restart service 1 with `pnpm --filter svc1 restart` after config changes.

### Service 2

- Service 2 lives in `packages/svc2/` and owns its own migrations.
- Restart service 2 with `pnpm --filter svc2 restart` after config changes.

### Service 3

- Service 3 lives in `packages/svc3/` and owns its own migrations.
- Restart service 3 with `pnpm --filter svc3 restart` after config changes.
