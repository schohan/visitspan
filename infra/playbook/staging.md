# Set up staging

Staging is a second, smaller server that runs the same images, settings and release command as production. It shares no data or secrets with production. Every merge to `main` is released to it and tried in a browser.

Use only generated or consented clips there.

## 1. The server

1. [Prepare the host](prepare-host.md). Point `staging.<your domain>` at it.
2. Follow [First install](first-install.md) with `--env staging`. Use different secrets, email key and backup destination from production.
3. Release one commit by hand: `visitspan deploy COMMIT`.

Search engines are told not to list staging, and nobody can sign up without an invitation.

## 2. The test account

In the app, invite a mailbox you own as administrator of an organization called `Release checks`. Add one property and one camera. The browser journey signs in as this account, so give it a password used nowhere else.

## 3. A key that can only release

On your own computer, make a key for GitHub:

```bash
ssh-keygen -t ed25519 -N "" -C github-staging -f ./github-staging
```

On the staging server, add one line to `~/.ssh/authorized_keys`, with the contents of `github-staging.pub` at the end:

```text
restrict,command="$HOME/visitspan/bin/visitspan --env staging deploy -- \"$SSH_ORIGINAL_COMMAND\"" ssh-ed25519 AAAA... github-staging
```

The key can release a commit from `main` and do nothing else. It cannot open a shell.

## 4. GitHub settings

In the repository, open **Settings → Environments** and create `staging`. Limit it to the `main` branch. Then add:

| Where | Name | Value |
| --- | --- | --- |
| Environment secret | `STAGING_SSH_KEY` | The private key file from step 3. Then delete the file |
| Environment secret | `STAGING_TEST_EMAIL`, `STAGING_TEST_PASSWORD` | The account from step 2 |
| Repository variable | `STAGING_URL` | `https://staging.<your domain>` |
| Repository variable | `STAGING_KNOWN_HOSTS` | Output of `ssh-keyscan staging.<your domain>`, compared with the server's own key |
| Repository variable | `STAGING_HOST` | `user@staging.<your domain>`. Add it last: it turns the job on |

## 5. Outside checks

- **Backups:** set `BACKUP_REMOTE`, run `visitspan backup`, and look at the copy.
- **Alerts:** set `ALERT_WEBHOOK_URL`, then run `visitspan alert-test`. Ask the person on call whether it arrived.
- **Uptime:** the built-in check runs on the server it watches, so it cannot report that server going down. Point an outside monitoring service at `https://staging.<your domain>/api/ready`. It answers 200 when the app and database work. Do the same for production.

## Try the journey yourself

```bash
STAGING_URL=https://staging.example.com STAGING_TEST_EMAIL=... STAGING_TEST_PASSWORD=... pnpm test:staging
```
