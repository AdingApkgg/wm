# Production on localhost-1

The public path is Cloudflare Tunnel `alice` → `127.0.0.1:3101` → Caddy →
a snapshot of `apps/web/dist`. TLS terminates at Cloudflare. Caddy listens only on
loopback through Docker; the Vite dev server on 3100 is independent and is not public.

`compose.yaml` uses the existing Caddy 2.11.4 image, with a read-only site/config
and `restart: unless-stopped`. Docker is enabled at boot on this host.

## Publish

Run on the Linux build host, from `/home/i/wmai`:

```sh
bun run build
release="$(git rev-parse --short HEAD)-$(date +%Y%m%d-%H%M%S)"
mkdir -p "/home/i/.local/share/wmai/releases/$release"
cp -a apps/web/dist/. "/home/i/.local/share/wmai/releases/$release/"
ln -s "releases/$release" /home/i/.local/share/wmai/current.next
mv -Tf /home/i/.local/share/wmai/current.next /home/i/.local/share/wmai/current
docker compose -f ops/compose.yaml up -d --pull never
```

The relative `current` symlink works inside the container at `/srv/current`.
Retain previous releases for rollback. Changing the symlink publishes without restarting
Caddy; changing `Caddyfile` requires `docker compose -f ops/compose.yaml restart web`.

HTML and unversioned files revalidate; hashed `/assets/*` files are immutable.
SPA deep links fall back to `index.html`; missing assets and obsolete dev endpoints
return 404 instead.

## Inspect / rollback

```sh
docker compose -f ops/compose.yaml ps
docker compose -f ops/compose.yaml logs --tail 30
curl -I http://127.0.0.1:3101/
curl -I https://wmai.saop.cc/play/builtin%3Ademo
```

To roll back a release, atomically repoint `current` to a retained release in the
same way as above. To restore the old dev origin, change **only**
`wmai.saop.cc` in the current tunnel configuration to `http://127.0.0.1:3100`.
Do not restore an old shared tunnel configuration after unrelated entries have changed.

The initial cutover backup and update/rollback payloads live under
`/home/i/wmai-tunnel-backup/alice-static.*.json`. Tunnel account:
`7f5c560b7646eac687611b380f594b58`; tunnel:
`65ad5231-3e8f-4263-900e-dad5b9463dec`. Manage it through `cf tunnels config`
with `CLOUDFLARE_ACCOUNT_ID` set and the configured network proxy.
