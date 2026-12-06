# Acme Web

This is the monorepo for the Acme dashboard. It uses **Next.js 14**, TypeScript and Postgres.
See [the architecture doc](docs/architecture.md) for the big picture.

## Commands

```bash
npm install        # install deps
npm run dev        # start the dev server on :3000
npm test           # run jest
npm run lint
```

- Use npm for installs; never commit `yarn.lock`.
- Run `npm test` before pushing.
- Tests use **Jest** and React Testing Library.

## Code style

- Indent with 2 spaces.
- Use single quotes and no semicolons (Prettier handles it).
- Prefer named exports. Don't use default exports except for Next.js pages.
- Use function components with hooks.
- Always run lint before committing.

## Workflow 🚀

1. Create a branch from `main`.
2. Open a PR; CI must be green.
3. Deploy with `make deploy` after merge.

## Gotchas

- The `apps/api/` folder has its own `.env.example`; copy it to `.env`.
- For now, skip the e2e tests on CI until the flaky login test is fixed.
- Don't touch `src/legacy/billing.ts`, it's being rewritten.
- Never use `any` in TypeScript.
- Use TypeScript for all new files.
