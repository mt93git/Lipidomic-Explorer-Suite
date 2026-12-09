# Failure alerts of the server's timers

When one of the Admin's or Nexo's timer jobs fails, `lab-unit-failed@<unit>.service` emails it at once (through Resend,
to `ALERT_TO`): which unit, when, how it ended and the end of its log. A unit that keeps failing is mailed again at most
every 6 hours. The alert comes from a drop-in, `OnFailure=lab-unit-failed@%n.service`, so the units themselves do not
change. A job fails when it exits with a code other than 0: the clinical workbook route answers 503 when it cannot read
the workbook, the deploy exits 1 when a deploy fails or is rolled back, and the backup scripts exit 1 on any error.

Units with the drop-in (systemd user units of the user that runs the services):

| Unit | Job |
| --- | --- |
| `lab-autodeploy@.service` (staging, production) | auto-deploy of Nexo and Admin |
| `admin-clinical-sync@.service` (staging, production) | hourly clinical workbook sync |
| `admin-results-check@.service` (staging, production) | hourly results check |
| `admin-notification-privacy@.service` (staging, production) | daily pseudonymising of old email-log addresses (`../notification-privacy`) |
| `admin-gateway-watch.service` | gateway reload when it lost its containers |
| `lipidomic-admin-prod-backup.service`, `admin-backup-offsite.service`, `admin-backup-restore-test.service` | Admin backups (`../admin-backup`) |
| `nexo-collab-backup.service` | Nexo collaboration backup |
| `lab-health-mail.service` | daily health mail (`../lab-health`) |

The Behaviour Atlas's timers are system units with their own alert, in the Atlas repository.

## Install (as the user that runs the services)

```bash
mkdir -p ~/lab-deploy/bin ~/.config/lab-alerts
cp unit-failed.sh ~/lab-deploy/bin/
cp -n env.example ~/.config/lab-alerts/alerts.env && chmod 600 ~/.config/lab-alerts/alerts.env   # fill in
cp lab-unit-failed@.service ~/.config/systemd/user/
for u in lab-autodeploy@ admin-clinical-sync@ admin-results-check@ admin-notification-privacy@ admin-gateway-watch lipidomic-admin-prod-backup \
         admin-backup-offsite admin-backup-restore-test nexo-collab-backup lab-health-mail; do
  mkdir -p ~/.config/systemd/user/$u.service.d && cp onfailure.conf ~/.config/systemd/user/$u.service.d/lab-alerts.conf
done
systemctl --user daemon-reload
systemctl --user show admin-clinical-sync@production.service -p OnFailure     # lab-unit-failed@admin-clinical-sync@production.service.service
set -a; . ~/.config/lab-alerts/alerts.env; set +a; bash ~/lab-deploy/bin/unit-failed.sh --test admin-clinical-sync@staging.service
```

## Test

`bash test_unit_failed.sh` (fake `systemctl`, `journalctl` and `curl`; no systemd, network or key).
