# Deploying GitForge

GitForge needs a persistent Linux process with a writable filesystem and
the real `git` binary — a long-lived server, not a serverless/edge
runtime. It shells out to `git http-backend` for push/pull and keeps bare
repos plus a SQLite db on disk. Pick one of the three paths below.

---

## 1. Fly.io (Dockerfile, included)

One-time setup, from this directory:

```
fly launch --no-deploy --copy-config --name <your-app-name>
```

When it asks to overwrite `fly.toml`, say no — it's already configured
with the volume mount and port. Then:

```
fly volumes create gitforge_data --region <region> --size 1
fly deploy
```

`<region>` must be the same value in both the volume and `primary_region`
in `fly.toml` — a mismatch fails the mount at boot, not at deploy time.
1 GB is plenty to start; bare repos are small, resize later with
`fly volumes extend` if needed.

Logs: `fly logs`. Shell in: `fly ssh console`.

---

## 2. Docker Compose (any VPS with Docker)

```
docker compose up -d --build
```

Data persists in the named volume `gitforge_data` across
`docker compose down` / `up`. Put a reverse proxy (Caddy, nginx, or Fly's
own edge) in front for TLS — the container itself serves plain HTTP on
`:3000`.

To update after a code change: `docker compose up -d --build` again; the
volume is untouched.

---

## 3. Bare VPS, no Docker (systemd + Caddy)

Requires Node 20+ and `git` installed on the box.

```
npm install --omit=dev
```

**systemd unit** — `/etc/systemd/system/gitforge.service`:

```ini
[Unit]
Description=GitForge
After=network.target

[Service]
Type=simple
User=gitforge
WorkingDirectory=/opt/gitforge
Environment=NODE_ENV=production
Environment=PORT=3000
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
```

Create the user and set ownership first — the app writes `data/` at
runtime and must not run as root:

```
useradd -r -s /usr/sbin/nologin gitforge
cp -r . /opt/gitforge
chown -R gitforge:gitforge /opt/gitforge
systemctl daemon-reload
systemctl enable --now gitforge
```

**Caddy** (automatic HTTPS) — `/etc/caddy/Caddyfile`:

```
your-domain.example {
    reverse_proxy localhost:3000
}
```

`systemctl reload caddy`. Git clone/push over HTTPS then works at
`https://your-domain.example/<owner>/<repo>.git` — no client-side change
needed beyond the URL.

---

## Common to all three

- `data/` holds everything stateful: the SQLite db, the session secret,
  and every bare repo. Back it up; losing it loses every account and
  every repo.
- The app binds to `PORT` (default 3000) and expects a reverse proxy or
  platform edge to terminate TLS — it serves plain HTTP itself.
- First deploy has an empty `data/`; the server creates the db, repo
  root, and a random session secret on first boot automatically.
