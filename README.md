# GitForge

Self-hosted git platform: real git push/pull over the smart-HTTP protocol,
a web UI for browsing repos (tree, blobs, commit log, commit diffs), and an
issue tracker with comments.

## Run

    npm install
    npm start        # listens on :3000 (PORT env var to override)

SQLite db and bare repos are created under `data/` on first run.

## Stack

Express 4, better-sqlite3, bcrypt, EJS, express-session with a
sqlite-backed store. Git transport shells out to the real `git` binary
(`git http-backend` for push/pull, `git ls-tree`/`show`/`log` for browsing)
— no git reimplementation, so it's wire-compatible with any git client.

## Routes

- `/` dashboard, `/register` `/login`
- `/new`, `POST /repos` — create repo (public or private)
- `/:owner/:name` — tree root; `/tree/:branch/*`, `/blob/:branch/*`,
  `/commits/:branch`, `/commit/:hash`
- `/:owner/:name.git/info/refs`, `/git-upload-pack`, `/git-receive-pack`
  — smart-HTTP git transport, HTTP Basic auth, enforces repo
  read/write permissions (private repos 404 for non-owners; push
  requires ownership)
- `/:owner/:name/issues` — list/filter, `/new`, `/:number`, comments,
  open/close (owner or author only)

## Clone/push

    git clone http://localhost:3000/<owner>/<repo>.git
    git push http://<user>:<password>@localhost:3000/<owner>/<repo>.git main

## Deploy

Needs a persistent process with a filesystem and a real `git` binary —
not a serverless/edge runtime (no native SQLite addon, no subprocess
exec, no persistent disk there). See `DEPLOY.md` for Fly.io, Docker
Compose, or a bare VPS with systemd + Caddy.
