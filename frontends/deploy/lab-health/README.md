# Lab server health mail (daily)

One email every morning (08:05) that says, line by line, OK or CHECK:

| Section | Lines |
| --- | --- |
| Sources | last good read of the clinical workbook (Admin database, read only), of the patient database and of the OneDrive movie folder (Behaviour Atlas journal), and of the Admin sample registry (Atlas database, read only) |
| Backups | newest Admin production backup on the server and on each copy target (with or without its wrapped key), last restore test, pre-deploy dumps, Nexo collaboration, Atlas (server and disk D), the Atlas renamed instance and the Mouse Atlas (disk D) |
| Deploys | what Admin and Nexo staging and production run, and their state; what the Atlas runs and how its last deploy ended |
| Keys | when the Atlas reader key (`atlas_reader`) expires |
| Units | failed Admin, Nexo and Atlas units now; Atlas watchdog restarts (human and mouse instances) and Admin gateway reloads in the last 24 hours |

The subject says "all good" or how many lines to check. The mail holds times, ages, counts, commit prefixes and unit
names, never a patient, sample, file or person name. Immediate alerts come from each unit's `OnFailure=`
(`../lab-alerts`); this is the summary that also catches what stops without failing.

## Install (as the user that runs the services, after `../lab-alerts`)

```bash
cp health-mail.py ~/lab-deploy/bin/
cp lab-health-mail.service lab-health-mail.timer ~/.config/systemd/user/
mkdir -p ~/.config/systemd/user/lab-health-mail.service.d && cp ../lab-alerts/onfailure.conf ~/.config/systemd/user/lab-health-mail.service.d/lab-alerts.conf
systemctl --user daemon-reload
sg docker -c "python3 ~/lab-deploy/bin/health-mail.py --print"     # read it without sending
systemctl --user start lab-health-mail.service                      # send one now
systemctl --user enable --now lab-health-mail.timer
```
