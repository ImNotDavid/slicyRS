# Putting a container behind the Cloudflare Tunnel (the `shared-tunnel` network)

For agents and people adding another service to this server. A `cloudflared` container is already running and attached to
the external Docker network **`shared-tunnel`**. It forwards each public hostname to a container on that network by name.
Cloudflare provides HTTPS, so your service needs no certificate and no open ports on the host.

slicyRS is set up this way: see `docker-compose.yml` (public `https://slice.icrobotics.co.uk` → `http://slicyrs:8000`).

## 1. Compose file

```yaml
services:
  web:                                   # your service
    build: .
    restart: unless-stopped
    # no "ports:" — the tunnel reaches the container over the network, so nothing is published on the host
    networks:
      default: {}                        # keep the stack's own network for its database, cache and so on
      shared-tunnel:
        aliases: [myapp]                 # the address the tunnel uses; must be unique on shared-tunnel

networks:
  shared-tunnel:
    external: true                       # already exists; do not let compose create or delete it
```

Rules:
- **Give it a unique alias.** Every stack on `shared-tunnel` shares one name space, and generic service names such as `app`,
  `web`, `api` and `db` will collide between stacks. Use the project's name (`slicyrs`, `myapp`). Check what is taken first:
  `docker network inspect shared-tunnel --format '{{range .Containers}}{{.Name}} {{end}}'` lists the containers; aliases
  are shown per container with `docker inspect <container> --format '{{json .NetworkSettings.Networks}}'`.
- **Attach only what the tunnel must reach.** Databases, workers and caches stay on the stack's own `default` network.
- **Listen on `0.0.0.0` inside the container**, not `127.0.0.1`, or other containers cannot connect.
- **Do not publish ports** (`ports:`). If you need one for debugging, bind it to `127.0.0.1` only.
- The network must exist before `docker compose up`. If it is missing (a new server), create it once with
  `docker network create shared-tunnel`; never remove it, because other stacks depend on it.

## 2. Cloudflare side

In Cloudflare Zero Trust → Networks → Tunnels → the existing tunnel → **Published application routes** → Add:
- Hostname: for example `myapp.icrobotics.co.uk`. Use one level of subdomain; deeper ones need Advanced Certificate Manager.
- Service URL: `http://<alias>:<container port>`, for example `http://myapp:3000`. Use plain `http` and the port the
  container listens on, not a host port.

Common mistakes: `http://localhost:…` (the tunnel's own container), a host port, or `http://<project>_default:…` (that is a
network's name, not an address).

## 3. What the app should expect behind the tunnel

- **HTTPS ends at Cloudflare;** the request arrives over plain HTTP. Trust the proxy headers (`X-Forwarded-Proto`,
  `X-Forwarded-For`, `CF-Connecting-IP`) so the app builds `https://` links and secure cookies. Examples: uvicorn
  `--proxy-headers --forwarded-allow-ips "*"`, Express `app.set("trust proxy", true)`, Django `SECURE_PROXY_SSL_HEADER`.
  Trusting every source is acceptable only because nothing reaches the container except through the network.
- **Set the public address** the app uses for links and sign-in redirects (for example `PUBLIC_URL`, `BASE_URL` or the OAuth
  redirect URI) to `https://<hostname>`.
- **Request size:** Cloudflare refuses request bodies over **100 MB** (Free and Pro plans). Cap uploads below that in the app,
  so users see the app's own message instead of a Cloudflare error.
- **Timeouts:** Cloudflare closes requests that send nothing for about **100 s** (error 524). Run long work in the background
  and poll, or stream progress.
- **WebSockets** work without extra settings.
- **Cloudflare Access** (an extra login in front) is optional. Machine clients such as agents, webhooks and gateways then need
  a bypass rule for their paths or a service token.

## 4. Check it

```bash
docker compose up -d
# from a throwaway container on the shared network: does the alias answer?
docker run --rm --network shared-tunnel curlimages/curl -sS -o /dev/null -w "%{http_code}\n" http://myapp:3000/
# then the public address
curl -sS -o /dev/null -w "%{http_code}\n" https://myapp.icrobotics.co.uk/
```

If the first check works and the second gives a 502, the route's Service URL is wrong, or `cloudflared` is not on
`shared-tunnel` (`docker network inspect shared-tunnel`). A 404 from Cloudflare means the hostname has no route yet.
