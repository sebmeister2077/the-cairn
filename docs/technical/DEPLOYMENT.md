# Deployment and Infrastructure Documentation

## 1. Project overview

This repository is intended to be deployed on a self-hosted Ubuntu Server using Docker.

The production environment runs independently on a home server.

## 2. Infrastructure architecture

The intended architecture is:

```text
Developer workstation (Windows)
             |
             | Git push
             v
           GitHub
             |
             | GitHub Actions
             v
     Cloudflare Access
             |
             v
       Cloudflare Tunnel
             |
             v
       Ubuntu Server
             |
        Docker Engine
          /      \
      FastAPI   Node.js
```

Cloudflare Tunnel provides connectivity without requiring inbound router port forwarding.

Public API access will use Cloudflare-managed DNS and HTTPS.

Administrative services, including SSH and Portainer, must remain protected and must not be exposed as unrestricted public services.

## 3. Server platform

The production server uses:

- Ubuntu Server 26.04 LTS.
- Docker Engine.
- Docker Compose plugin.
- Portainer Community Edition.
- Cloudflare Tunnel (`cloudflared`).

Docker and containerd use dedicated storage locations on a separate data disk.

## 4. Application deployment

### What runs where

| Traffic | Host | `RUN_SCHEDULED_JOBS` | `PROCESS_CONTRIBUTIONS` |
| --- | --- | --- | --- |
| Windows app (uploads, license checks) | Home server, `the-cairn-ingest` container | `auto` | `true` (default) |
| Web client | Free cloud host (512 MB) | `never` | `false` |

All hosts run the same backend code against the same Postgres and R2.

- **Scheduled jobs** (backups, cleanup) run only on the leader, chosen through a
  lease in Postgres (`backend/app/core/leader_election.py`). `never` on the small
  host keeps backups off it; they then only run while the home server is up.
- **Auction and map-feature uploads** are accepted by every host, but only the
  host with `PROCESS_CONTRIBUTIONS=true` parses, merges and publishes them
  (`backend/app/core/contribution_processing.py`):
  - A host with it `false` checks the key and the gzip stream, saves the body
    unchanged to the private bucket under `auction/inbox/` or
    `map-features/inbox/`, and adds a row to the `contribution_work` table. Map-feature
    deltas up to `CONTRIBUTION_LIGHT_MAX_BODY_BYTES` (2 MB) are still handled
    directly; bigger ones get a 409, so the Windows app sends a full snapshot.
  - The processing host checks `contribution_work` every `CONTRIBUTION_POLL_SECONDS`
    (15 s), stores the waiting uploads with the normal filter code, and runs the
    rebuilds. A job is marked done only after its rebuild succeeds.
  - If several hosts have it `true`, a lease (`contribution-processor` in
    `instance_leader`) picks one; another takes over within a minute if it stops.
  - While no processing host is up, uploads are still accepted and the public
    data only goes stale.
  - `GET /api/admin/contribution-processing` shows the active processor and the
    pending jobs.
- Admin auction rebuild / revoke called on a non-processing host is queued for
  the processing host. The revoke dry-run only works on the processing host.

### Files

| File | Purpose |
| --- | --- |
| `backend/Dockerfile.server` | Backend image: port 8000, non-root, one Uvicorn worker, health check on `/api/health`. Must not be renamed to `Dockerfile`: Railway would build it instead of using Railpack |
| `backend/Dockerfile.server.dockerignore` | Allow-list. A new top-level file the app needs at runtime must be added here |
| `deploy/compose.yaml` | The ingest container: 4 GB memory limit, `127.0.0.1:8001`, log rotation |
| `deploy/ingest.env.example` | Variables that must be set on the server |
| `deploy/deploy-the-cairn.sh` | Builds and starts one commit, rolls back if it is not healthy |
| `.github/workflows/deploy-ingest.yml` | Calls the script on each push to `main` that changes `backend/` |

The `/data` volume only holds temporary files, caches and logs. Nothing in it
needs a backup.

`/api/health` only shows that the process answers. It stays `ok` when the
database is unreachable, so read the logs after changing `ingest.env`.

## 5. CI/CD

1. A push to `main` that changes `backend/` starts the workflow.
2. The workflow connects over SSH through Cloudflare Access.
3. It runs `sudo deploy-the-cairn <commit>`, the only command `deploy` may run as root.
4. The script checks that the commit is on `main`, fetches `backend/` and builds the image.
5. It starts the container and waits for the health check. On failure it restores
   the previous image and the workflow fails.

Database migrations are not undone by a rollback.

To redeploy or go back to an older version, re-run that commit's workflow run, or
run `sudo deploy-the-cairn <full commit sha>` on the server.

### Deployment security

- `deploy` is not in the Docker group, which would be equivalent to root.
- `compose.yaml` and the script are installed by hand and root-owned. A push to
  `main` can change what runs inside the container, but not its mounts,
  privileges or ports. **Changes to files in `deploy/` must be reinstalled on the
  server** (step 1 below).
- App secrets exist only in `/etc/the-cairn/ingest.env`. GitHub holds only the
  five deployment secrets.
- Actions logs of a public repository are public. The script never prints
  application logs; after a failed deployment they are in
  `/var/lib/the-cairn/failed-deploy.log`.
- Never commit private SSH keys, Cloudflare tokens, passwords, or application secrets.

### First-time server setup

Run as the administrator account, after these files are on `main`.

1. Install the files. Repeat this whenever something in `deploy/` changes.

   ```bash
   sudo apt install -y git curl
   base=https://raw.githubusercontent.com/sebmeister2077/extract-VS-waypoints/main/deploy
   sudo install -d -m 700 /etc/the-cairn
   sudo curl -fsSL "$base/compose.yaml" -o /etc/the-cairn/compose.yaml
   sudo curl -fsSL "$base/deploy-the-cairn.sh" -o /usr/local/sbin/deploy-the-cairn
   sudo chmod 755 /usr/local/sbin/deploy-the-cairn
   ```

2. Create the env file. Copy the variables from the current ingest host and check
   them against `deploy/ingest.env.example`. Set `PUBLIC_BASE_URL` to the new hostname.

   ```bash
   sudo install -m 600 /dev/null /etc/the-cairn/ingest.env
   sudoedit /etc/the-cairn/ingest.env
   ```

3. Allow `deploy` to run the script, then validate the sudo configuration.

   ```bash
   echo 'deploy ALL=(root) NOPASSWD: /usr/local/sbin/deploy-the-cairn' \
     | sudo tee /etc/sudoers.d/deploy-the-cairn
   sudo chmod 440 /etc/sudoers.d/deploy-the-cairn
   sudo visudo -c
   ```

4. Deploy once by hand and check the result.

   ```bash
   sudo deploy-the-cairn "$(git ls-remote https://github.com/sebmeister2077/extract-VS-waypoints.git refs/heads/main | cut -f1)"
   curl http://127.0.0.1:8001/api/health
   sudo docker logs the-cairn-ingest 2>&1 | grep -iE 'error|warning|leader'
   ```

5. In the Cloudflare Tunnel, add a public hostname for the ingest API pointing to
   service type `HTTP`, URL `127.0.0.1:8001`. Not `localhost`: it can resolve to
   IPv6, where the container does not listen, and Cloudflare then returns 502.

   - Do not put a Cloudflare Access policy on it: the Windows app cannot log in to one.
   - Turn off bot challenges for it. The Windows app treats any 4xx as a rejected
     license and deletes its cached token, so a challenge page locks users out.

6. Enable the workflow: add a repository **variable** (not a secret) named
   `DEPLOY_SSH_KNOWN_HOSTS` with the server's SSH host key. On the workstation that
   already connects through Cloudflare, this prints it:

   ```powershell
   ssh-keygen -F <ssh-hostname>
   ```

   Until the variable exists, the workflow is skipped.

### Moving the Windows app

Released versions of the Windows app have an ingest URL compiled in. Versions with server
discovery first read `https://the-cairn.com/server.json`, which is the static file
`frontend/public/server.json` served by the website on Vercel:

```json
{ "api": "https://ingest.the-cairn.com" }
```

`api` replaces the compiled-in license and publish URLs, so moving the ingest API to a
new host only needs this file changed and the website redeployed. It is a static file:
no extra running service. Apps cache the last value, so a website outage keeps them on
the previous host. URLs a user passes with `--license-url` / `--publish-url` are not
replaced. `api` must be `https`.

Vercel serves a real file before the `/(.*)` → `/index.html` rewrite in
`frontend/vercel.json`, and revalidates static files on every request, so a deploy
takes effect immediately. Do not rename or move the file: released apps request this
exact URL.

To move the ingest API:

1. Test one machine first by starting the app with
   `--publish-url https://<ingest-hostname> --license-url https://<ingest-hostname>`.
2. Change `frontend/public/server.json` and deploy the website. Apps with server
   discovery switch on their next start.
3. Set `RUN_SCHEDULED_JOBS=never` on the free web host.
4. Keep the old ingest host running until its logs show no more app traffic. Older app
   versions without server discovery keep using their compiled-in URL until they update.
   Set `PROCESS_CONTRIBUTIONS=false` on it (and on any other small host) so uploads it
   still receives are queued for the home server instead of processed there. Deploy
   the code that knows this variable first: older code ignores it.

Both hosts may receive uploads during the overlap. Each rebuild reads all sources
from R2, so the worst case is a briefly outdated file until the next upload.

### Operations

```bash
sudo docker logs -f the-cairn-ingest
sudo docker stats --no-stream the-cairn-ingest
# After editing ingest.env (sudo sh -c, because the folder is root-only):
sudo sh -c 'cd /etc/the-cairn && docker compose up -d --wait'
```

If the container is killed for lack of memory, `process_lifecycle` in Postgres has a
`crashed_ungraceful` row with its peak memory. Raise `mem_limit` and
`memswap_limit` together, and leave room for the other services on the 8 GB host.
## 6. Networking and security

Cloudflare Tunnel is used for connectivity between the server and Cloudflare.

Expected public application hostnames should be defined for each deployed application.

Administrative access:

- SSH is protected by Cloudflare Access.
- Portainer is accessible through a local SSH tunnel.
- Docker's management socket must never be exposed publicly.
- Database ports must not be exposed directly to the internet.

Applications should implement their own authentication and authorization where needed. Cloudflare HTTPS alone does not provide application-level authentication.

## 7. Storage

Persistent server storage is located on a dedicated data disk.

The intended directory layout is:

```text
/srv/storage/
├── docker/
├── postgresql/
├── apps/
├── backups/
└── shared/
```

Application data should be persisted outside disposable containers.

Backups should be implemented and tested before storing important production data.

## 8. Operational conventions

- Use Docker Compose to manage application stacks.
- Keep production configuration separate from development configuration.
- Use environment variables for configuration.
- Keep `.env` files out of Git.
- Maintain an appropriate `.gitignore`.
- Pin production container image versions where practical.
- Add health checks and restart policies.
- Review logs after deployment.
- Document changes to infrastructure in this file.

## 9. Current implementation status

| Component | Status |
| --- | --- |
| Ubuntu Server | Installed |
| Docker Engine | Installed |
| Docker Compose | Installed |
| Persistent HDD storage | Configured |
| Portainer | Installed |
| Cloudflare Tunnel | Connected |
| Cloudflare DNS | Managed by Cloudflare |
| Cloudflare Access SSH application | Created |
| SSH route through Cloudflare | Configured |
| Dedicated deployment user | Created |
| Dedicated deployment SSH key | Generated and installed |
| GitHub Actions secrets | Configured |
| Backend Dockerfile | Created, tested locally |
| Ingest API Compose deployment | Running on the server |
| Automated deployment workflow | Working |
| Node.js application | Not created |
| Public API hostnames | Ingest API on `https://ingest.the-cairn.com`; Windows app defaults to it and reads `server.json` (next release) |
| Application monitoring and backups | To be implemented |

## 10. Important maintenance principle

This document describes the intended infrastructure and deployment approach.

Whenever the actual implementation changes, update the documentation to reflect the real configuration. Do not treat planned features as completed features.
