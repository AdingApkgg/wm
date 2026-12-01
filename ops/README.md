# Production on localhost-1

Run this procedure from `/home/i/wmai` as user `i`, during an approved release window.
Do not modify the shared Cloudflare Tunnel, add public ports, or introduce Nginx or
a public Vite server.

## Topology and constraints

- The existing public path is Cloudflare Tunnel `alice` → `127.0.0.1:3101` →
  `wmai-static-web-1` (`caddy:2.11.4-alpine`). TLS terminates at Cloudflare.
- Caddy keeps `admin off` and a read-only root filesystem. The static root remains
  `/srv/current`, with host `/home/i/.local/share/wmai` mounted read-only at `/srv`.
- `/api` and `/api/*` are forwarded unchanged to `unix//run/wmai-api/api.sock`;
  the `/api` prefix is not stripped. An unavailable API returns a proxy error,
  never the SPA HTML shell.
- Immutable caching for `/assets/*`, the existing static-file/missing-file 404
  rules for `/songs/*`, `/shots/*`, `/src/*` and other static paths, and the SPA
  fallback remain unchanged.
- The API fetches catalog metadata only from its fixed GitHub source. It does not
  proxy audio, images, or other media; media continues to use its original source.
  The API implementation enforces this boundary; Caddy adds no external proxy route.

API runtime layout, owned by user `i`:

```text
/home/i/.local/share/wmai-api/
  releases/<api-release>/index.js    # Immutable bundled Bun artifact
  current -> releases/<api-release> # Must be a relative symlink
  run/api.sock                     # Persistent run directory; socket replaced at startup
  cache/catalog.json               # Warm cache retained across API releases
```

`ops/wmai-api.service` is a **systemd USER** unit, not a system-level unit.
It runs `/home/i/.bun/bin/bun`. HTTP(S)/ALL_PROXY, including lowercase variants,
point to the existing `http://127.0.0.1:11090`; NO_PROXY is
`localhost,127.0.0.1,::1`. The API binds no TCP port and does not use 3102.
The proxy must already be available; a successful health check does not prove
GitHub connectivity.

The unit provides restart-on-failure with rate limiting, limits of 512 MiB memory,
64 tasks, and 8192 file descriptors, and moderate NoNewPrivileges/seccomp
restrictions. It avoids sandboxing that requires sudo, user namespaces, or mount
namespaces. Monitor resource limits against the real catalog and workload.

## Phase one: start the API, retain the existing frontend

### 1. Pre-create directories and prepare an immutable artifact

Do not put the cache or run directory inside releases, or replace/recreate the run
directory itself. Compose uses `create_host_path: false`: a missing directory
fails rather than being silently created with root ownership.

```sh
# Run as user i.
cd /home/i/wmai
install -d -m 0755 /home/i/.local/share/wmai-api
install -d -m 0755 /home/i/.local/share/wmai-api/releases
install -d -m 0755 /home/i/.local/share/wmai-api/run
install -d -m 0700 /home/i/.local/share/wmai-api/cache
```

First record the FE/API `readlink current` targets, Git commits, build results,
and validation results in a release compatibility table. **`4c07088` is the
preferred frontend rollback point**; also retain the oldest **`90905c7`** release.
Keep previous API releases, if any, and the cache. Never overwrite a published
release directory.

After completing API tests and bundling, place the artifact in a **new**
`releases/<api-release>/index.js`. It must not depend on source files or the
workspace; make the artifact and release directory read-only. Atomically set API
`current` using a temporary relative symlink and `mv -Tf`. Do not run workspace
source directly. Confirm that user `i` can read
`/home/i/.local/share/wmai-api/current/index.js`.

### 2. Install and start the USER unit

```sh
install -d -m 0755 /home/i/.config/systemd/user
install -m 0644 ops/wmai-api.service /home/i/.config/systemd/user/wmai-api.service
timeout 15s systemctl --user daemon-reload
timeout 30s systemctl --user enable --now wmai-api.service
```

For an existing service, explicitly restart the USER unit after switching the API
symlink. Confirm the user manager's boot and post-logout lifetime policy
(lingering). If it is not configured, arrange the necessary administrator action
separately; do not substitute a system-level unit or silently change system policy.

Before startup, ensure no other process is listening on the same socket path.
`ExecStartPre` removes only a socket named `api.sock` directly inside the run
directory and owned by the service user. A regular file, symlink, or socket owned
by another user causes startup to fail safely. No other deletion is performed;
old releases, cache files, and user data are not cleaned up.

Caddy currently runs as container root and can connect through the read-only
directory mount. The service uses `UMask=0022` and the run directory is mode 0755.
Revalidate permissions if the container UID, rootless/userns configuration, or
capabilities change. Do not work around permission failures by broadly relaxing
permissions on the home directory.

### 3. Warm the cache directly, then connect Caddy to the API

```sh
# Both responses must be JSON; catalog must contain real entries, not just liveness.
timeout 15s curl --fail --silent --show-error --max-time 10 \
  --unix-socket /home/i/.local/share/wmai-api/run/api.sock http://localhost/api/health
timeout 60s curl --fail --silent --show-error --max-time 55 \
  --unix-socket /home/i/.local/share/wmai-api/run/api.sock \
  'http://localhost/api/catalog?limit=1'
test -s /home/i/.local/share/wmai-api/cache/catalog.json
```

Verify health reports `status=ok`; catalog has `total > 0`, nonempty `entries`,
and a `revision`. Require `stale=false` for the initial rollout and confirm the
cache has been persisted. Inspect service logs for proxy failures, permission
errors, and restart loops. Health alone is not sufficient to switch the frontend.

Next run Compose config and Caddy adapt/validate checks. The only added Compose
mount is `/home/i/.local/share/wmai-api/run:/run/wmai-api:ro`; existing ports and
mounts remain unchanged. **Adding the mount requires recreating the web container;
a restart does not add mounts.** With `admin off`, the admin API cannot reload
Caddy. Editing the Caddyfile on disk alone does not change the active routes.

```sh
# Run in a maintenance window; leave the Tunnel and current symlinks unchanged.
timeout 15s docker compose -f ops/compose.yaml config --quiet
timeout 90s docker compose -f ops/compose.yaml up -d --no-deps --force-recreate --pull never web
```

Confirm the run mount and production Caddy routes are active, then check through
`http://127.0.0.1:3101`:

- `/api/health` and `/api/catalog?limit=1`: successful JSON responses, with catalog data;
- `/api` and `/api/not-found`: API JSON 404 responses, not `index.html`;
- `/` and `/play/builtin%3Ajudgetest`: the existing frontend HTML loads normally (the fixture chart
  itself is not deployed, so the deep link may end in the load-error card — the shell is what is
  being checked);
- An actual hashed `/assets/*` file: 200 with immutable `Cache-Control`;
- Random missing `/assets/*`, `/songs/*`, `/shots/*`, and `/src/*` files: 404, and the miss under
  `/assets/*` must report `Cache-Control: no-cache` (see the note below);

Repeat representative checks through `https://wmai.saop.cc`. Confirm no Tunnel
change is needed and old errors are not being served from cache. If the API fails
any of these checks, retain the existing frontend and do not proceed to phase two.

## Phase two: publish the matching frontend

After completing tests and the build for the matching frontend, copy
`apps/web/dist/` into a new
`/home/i/.local/share/wmai/releases/<fe-release>/` directory. Record its matching
API release, FE release, commit, and build validation. Do not overwrite old releases.

Publish the frontend atomically with a relative symlink:

```sh
# Replace <fe-release> with the validated release; current.next must not already exist.
ln -s 'releases/<fe-release>' /home/i/.local/share/wmai/current.next
mv -Tf /home/i/.local/share/wmai/current.next /home/i/.local/share/wmai/current
```

Changing only the FE symlink does not require a Caddy restart. Verify the homepage,
deep links, catalog search/pagination/details, media loading from original sources,
static caching, and missing-file 404 responses. HTML and unversioned files
revalidate; hashed assets are immutable. A miss under `/assets/*` is deliberately **not** immutable:
`handle_errors` re-declares `Cache-Control: no-cache` there, so a file that is missing at deploy time
cannot be cached as a 404 for a year in a client that already saved it.

## Coordinated rollback and retention

- Keep an API release ↔ FE release compatibility record for every deployment.
  Do not roll back only the API while leaving a frontend that requires an
  incompatible interface. Use `4c07088` as the preferred FE rollback point and
  continue retaining `90905c7`.
- First atomically restore the matching old frontend (or the validated static
  artifact for `4c07088`), then restore the corresponding relative API `current`
  symlink and restart the USER unit. Do not overwrite releases, delete the cache,
  or change the run directory during rollback.
- For the initial API introduction, if no previous API exists, restore the
  `4c07088` static frontend first, then decide whether to stop the API. Stopping it
  while retaining the `/api` routes produces 502 responses, never HTML fallback.
  To remove the API routes and mount entirely, restore the original Caddy/Compose
  configuration and recreate web during a maintenance window. The static origin
  remains on 3101.
- Recheck the API, if still enabled, and static pages after rollback. Do not clean
  up old releases or user data, modify the shared Tunnel, restore an old shared
  Tunnel backup, or switch back to a public Vite origin.

## Validation boundary

The isolated operations check log is `/tmp/wmai-hono-ops-check.log`. These checks
cover Compose parsing, Caddy adapt/validate with the existing official image, and
routing through a temporary Unix socket, temporary static directory, and separate
Caddy container. They use only `127.0.0.1:4198`, do not access or replace production
run/current paths, and do not use 3102.

A simulated backend establishes transport and routing behavior only, not
production readiness. Validate the actual Bun/Hono bundle, GitHub access through
the configured proxy, persistent cache behavior, USER manager constraints, and
public-domain behavior in the order above. Successful staging checks do not
replace the full test suite or production acceptance checks.
