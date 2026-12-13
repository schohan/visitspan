# Prepare the Host

Get a remote server ready to run VisitSpan. Do this once per machine, before [first install](first-install.md).

## Install the tools

On the server, install:

- Docker with the Compose plugin (`docker compose version` must succeed)
- `git`
- `curl`
- `openssl`
- `cron` (usually present). Setup uses it for nightly backups and the health check.
- `rsync` or `rclone`, whichever you will use to copy backups off the machine

The SSH user must be able to talk to the Docker daemon. That is root, or a user in the `docker` group. Membership in the `docker` group is root-equivalent on that machine, so use a dedicated user that nobody else logs in as. Confirm the tools before cloning:

```bash
ssh user@your-server 'docker info >/dev/null && docker compose version && git --version && curl --version && openssl version && command -v crontab'
```

The server needs outbound network access. The first install pulls base images, and the execution plane downloads the YOLOX detector model.

## Start Docker at boot

The containers use `restart: unless-stopped`, so they come back after a reboot only if the Docker daemon itself starts at boot:

```bash
sudo systemctl enable --now docker
```

## Firewall

Allow SSH, and HTTP and HTTPS if you use the Caddy proxy. Everything else stays closed:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Docker publishes container ports by editing `iptables` directly, so `ufw` rules do **not** protect them. The real protection is the bind address in the env file: `CP_BIND`, `EXEC_API_BIND`, and `MONGO_BIND` all default to `127.0.0.1`, which keeps those ports on the server itself, and only Caddy listens on the public interfaces. Never set `MONGO_BIND` to anything else. MongoDB has no authentication. The port numbers are one block in `~/visitspan/.env`, changed with `visitspan ports`; see [Change ports](operate.md#change-ports).

## Choose the layout, HTTPS, and the public origin

Everything VisitSpan owns on the host lives in one folder, `visitspan`, in the SSH user's home directory. The same layout applies to every environment, so a path in a playbook means the same thing on every host.

```text
~/visitspan/
├── .env      settings and secrets (created by setup)
├── app/      git checkout
├── data/     video-storage/, video-artifacts/, models/, mongo/, backups/, logs/, releases.log
└── bin/      the visitspan command (created by setup)
```

Decide these values and keep them for the first install:

- **Checkout path.** `~/visitspan/app`. The checkout must be named `app` inside the folder. The scripts find the folder from there.
- **Data directory.** `~/visitspan/data`, the default. Recordings, artifacts, the detector model, MongoDB's files, backups, and logs go here. The path cannot contain spaces. If recordings need a larger disk, mount that disk at `~/visitspan/data` or symlink it there rather than changing the path.
- **Public origin.** The URL operators type in a browser, for example `https://visitspan.example.com`. This becomes `BETTER_AUTH_URL`.
- **HTTPS.** Prefer `--proxy caddy`. Setup then runs a Caddy container that gets and renews a Let's Encrypt certificate for the host in the origin, redirects HTTP to HTTPS, and forwards to the control plane. It needs a DNS record pointing the name at this server and ports 80 and 443 open. Without it, the control plane is plain HTTP on `CP_BIND:CP_PORT` and you must put your own TLS terminator in front.

`CP_BIND` controls where the control plane listens:

- `127.0.0.1` (the default, and what `--proxy caddy` uses) accepts connections only on the server itself.
- `0.0.0.0` publishes `CP_PORT` (default `3000`) on every interface. Use it only with your own proxy or firewall in front, and set `BETTER_AUTH_URL` to the origin operators actually open.

Nothing in this layout needs `sudo`. The containers, including MongoDB and Caddy, run as the SSH user's UID and GID, so every file under `~/visitspan` belongs to that user and the folder can be copied, moved, or deleted without `sudo`.

## Clone the repository

```bash
ssh user@your-server
mkdir -p ~/visitspan
git clone <your-repo-url> ~/visitspan/app
```

Confirm the branch you intend to install is checked out. The first install builds whatever commit is in that working tree.

Next: [First install](first-install.md).
