# Tomato Live: repository guidance

## Local development and test infrastructure

- Docker is not available locally. Do **not** add or run Docker Compose.
- Local development and tests use `DATABASE_URL` and `REDIS_URL` from an untracked `.env` file. These must point to dedicated cloud development instances, never production.
- Never run migrations, seed data, destructive commands, or tests against a production database or Redis instance.
- Keep the production `Dockerfile`: Render builds it remotely.

## Source brief

The full project contract, phases, endpoints, schema, auth rules, and deployment requirements are in `AGENTS (2).md`. Its Docker Compose instruction is superseded by this file.

## Git

The user performs all GitHub changes. Do not run `git add`, `git commit`, `git push`, `git pull`, `git merge`, `git rebase`, `git reset`, tagging, remote changes, `gh`, or GitHub API writes. Read-only Git commands are allowed.
