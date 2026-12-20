# Appliance update center

Open **Settings → System updates** to see the running and previous builds. Installation affects every workspace on this appliance. To install an update, sign in as a workspace owner whose user ID the host administrator has authorized.

1. Choose **Check for updates** to refresh a configured release feed. The service also checks every six hours. For offline updates, choose **Upload package** and select a signed `.tiupdate` file under 8 GiB. Neither action starts installation.
2. Review the release notes and image digest. Select **Check compatibility** to verify the exact build and test migrations against a database copy. If migrations change, plan for recovery from a full backup.
3. Reserve downtime, pause schedules and finish active runs and recordings. Choose **Update now** or **Schedule update** for a local time within 30 days. Confirm the build and timing. You can cancel a scheduled update until maintenance starts.
4. Follow backup, installation and health checks on the same page. It reconnects after restart. Verify the running build and the result in **Update history** before resuming work.

## Enable the host service

Verify the full signed release with the latest independently trusted verifier and publisher key. On an older appliance, use the [offline operator procedure](#offline-operator-procedure) to upgrade the app first. The manual upgrade preserves the existing host tools, so substitute the verified release’s `install_updates.py` path in the command below.

Run the installer during a maintenance window. Replace `USER_ID` with the workspace owner's exact user ID, shown under **Settings → System updates** before setup. Repeat `--operator` for additional owners. For automatic checks, add `--feed HTTPS_DIRECTORY` with a trusted HTTPS release directory URL free of credentials and query strings. Omit it for offline use.

```sh
sudo python3 /opt/testimprint/install_updates.py --maintenance-window --operator USER_ID --key /trusted/testimprint.pub
```

The installer restarts the application and enables the host service. Confirm **Service connected** in Settings. If the service is unavailable, check `sudo systemctl status testimprint-updates` on the host.

## Request maintenance

Open **Team tools → Workspace controls → Appliance updates**. Members with Manage operations permission can see the running and previous builds, staged archive digest, recent operator actions and their workspace’s receipts. A workspace owner can confirm a request against a published release. Share that receipt with your operator to agree on a maintenance window. The request records intent only. It never sends a message, installs software or runs a host command.

## Notify open workspaces

Visible workspace tabs check the deployed web app every two minutes and when a tab regains focus or reconnects. The check compares the loaded script and stylesheet filenames with a fresh copy of the app's start page. A changed file prompts the user to [refresh when ready](/docs/getting-started#refresh-an-open-tab-after-an-update). A staged package or a server-only change with identical browser files leaves the tab alone.

The prompt needs no operator permissions. Keep HTML uncached at any reverse proxy, including requests to `/index.html?check=update`. Hashed assets can keep their long cache lifetime. An open tab that predates this feature needs one manual refresh after installation.

## Offline operator procedure

Use the trusted TestImprint update helper on the Ubuntu appliance host. It needs Python 3, Docker with Compose, the installed appliance runtime and root privileges for host maintenance. Keep the helper outside the package being verified. The application container needs no Docker socket. A maintenance restart affects all workspaces.

Use the installed verifier with a publisher Ed25519 public key obtained independently of the release. On a legacy image, provision a trusted copy of the verifier separately. Keep the full signed bundle together during verification.

```sh
python3 /opt/testimprint/release.py verify /path/to/release --key /trusted/testimprint.pub
```

Check the expected version and commit. Use the printed payload manifest digest as `MANIFEST_SHA256` below. The signature covers the OVA, deployment guide, helper scripts and these application update files.

- `version` contains the application image tag.
- `images.tar.gz` is a gzipped Docker save archive containing the declared TestImprint tag and optionally caddy:2-alpine.
- `payload.sha256` contains standard SHA256 entries for both files. The helper imports these two files only. It preserves the installed runtime and configuration.

On older images the helper may be named `TestImprint-Update`. Substitute the correct trusted path and replace uppercase placeholders with the verified values. Verify accepts an unprivileged account. Staging copies the release to a private directory and publishes the catalog.

```sh
/opt/testimprint/update verify /path/to/release --sha256 MANIFEST_SHA256
sudo /opt/testimprint/update stage /path/to/release --sha256 MANIFEST_SHA256
sudo /opt/testimprint/update status
```

Confirm the exact **archive** SHA256 and tag against the trusted release. Allow disk space for staging, an installed archive copy, prior releases, database snapshots and a migration trial. Pause schedules, finish runs and recordings, and prevent new work during maintenance. The helper checks queue depth, active work, health and browser processes before switching. Those checks cannot prevent a new job being submitted between checks.

```sh
sudo /opt/testimprint/update apply TAG --sha256 ARCHIVE_SHA256
sudo /opt/testimprint/update status
```

The helper validates the installed checksums and running image, loads the archive locally, retains the prior image archive and version, and takes a verified SQLite online backup. It runs the candidate image’s migration entry point against a disposable copy with networking disabled. The installed runtime then starts the selected release. The helper checks the running image and readiness before publishing the result.

## Rollback and recovery

In **System updates**, expand **Roll back to** and check compatibility before confirming an immediate or scheduled rollback. If **Manual recovery required** appears, pause work, record the job ID and message, and stop the service before recovery.

```sh
sudo systemctl stop testimprint-updates
```

Preserve the live data and review the host logs with the operator. Restore the matching build, catalog, data and configuration from a verified backup. Only after confirming application health and workspace data should you reconcile and restart the service. Reconciliation verifies the restored installation and clears the maintenance lock. It does not restore files.

```sh
sudo python3 /usr/local/lib/testimprint-updates/update_service.py --reconcile &&
  sudo systemctl start testimprint-updates
```

### Manual rollback on older appliances

Only the previous release retained by the helper is eligible for rollback. The helper checks that the migration file names and hashes match, then repeats the backup and trial before switching. Confirm application-level compatibility with the release notes as well. Rollback keeps the live database.

```sh
sudo /opt/testimprint/update rollback PREVIOUS_TAG --sha256 PREVIOUS_ARCHIVE_SHA256
```

A failed switch with matching migrations attempts to restart the previous release. When migrations differ, stop and review the database and backup with the operator. Never overwrite live data automatically. A manual database restoration can lose newer changes. Keep the matching appliance secrets and evidence volumes in your regular secure backups.

The operator catalog and private snapshots live under `/var/backups/testimprint-updates`. Monitor disk usage and retain required backups. The application reads a display copy at `/data/database/testimprint-updates.json`. The host never executes data from the display copy or workspace receipts. Status republishes the host catalog. If the build and catalog disagree after an interrupted or external installation, reconcile them on the host before another update.


## Rehearse recovery

Keep a complete powered-off VM backup in independent storage. For a separate application backup, reserve a maintenance window and pause admissions and schedules. The backup utility briefly stops both services and copies the configuration, database, evidence, mobile builds and proxy volumes. It restarts the service and verifies the copy in new temporary volumes with networking disabled.

```sh
sudo /opt/testimprint/recovery.py backup --maintenance-window --keep 7
sudo /opt/testimprint/recovery.py monitor --max-hours 36
sudo /opt/testimprint/recovery.py drill BACKUP_NAME --candidate LOCAL_TAG
```

Use the printed backup name and a verified candidate image already loaded on the host. The drill checks the archived content, CA certificate, application encryption key, SQLite integrity and migrations. It removes only the temporary restore volumes. Copy verified backups from `/var/backups/testimprint-recovery` to encrypted independent storage. They contain private keys and credentials. Alert on monitor failures or missed backups and test recovery of the whole VM on an isolated network before relying on it.
