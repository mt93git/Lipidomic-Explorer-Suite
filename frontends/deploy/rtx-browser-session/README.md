# Signing the server's Chrome in again (for anyone who is not Gerardo)

Three jobs on the lab's server read files from Yale's SharePoint and OneDrive through one Chrome that stays signed in:

| Job | What it reads | How often |
| --- | --- | --- |
| Admin's clinical workbook sync (`admin-clinical-sync@production`) | the hospital's clinical workbook (the client's SharePoint file) | every hour at :17 |
| Behaviour Atlas patient database sync (`behaviour-atlas-patient-db`) | the study's patient database workbook (a OneDrive file) | every 30 minutes, 07:00 to 23:30 |
| Behaviour Atlas movie watcher (`behaviour-atlas-movie-watcher`) | the shared OneDrive folder of new movies | Monday to Friday, 19:00 to 22:55 |

That Chrome runs on the **Windows** side of the server with its own profile (`%USERPROFILE%\atlas-onedrive\profile`)
and listens for the DevTools protocol on Windows' `127.0.0.1:9334`. The Atlas's `behaviour-atlas-cdp-relay.service`
brings that port into Linux, where the jobs use it. No password or token is stored anywhere: the jobs use the session
someone opened in that Chrome. When the session ends (Microsoft asks to sign in again every few weeks, or after a
password change), the jobs stop reading until someone signs in again.

## How you know

- An email "`admin-clinical-sync@production.service failed`" (the route answered 503: session refused or Chrome not
  answering) or "`behaviour-atlas-patient-db.service failed`" (exit status 2), or the movie watcher's sign-in email.
- The daily health mail: CHECK on "Clinical workbook" or "Patient database".

## What you need

1. **SSH to the server** (its Cloudflare access and an SSH key): Gerardo adds you.
2. **A computer with Chrome.**
3. **A Yale account that can open the three files above.** Whoever signs in, the three jobs then read with that
   account's access: the files must be shared with it first. Never sign in with someone else's password.

The port gives full control of a browser signed in to Yale. Open the tunnel only to sign in and close it right after;
never make port 9334 reachable from anywhere else.

## Steps

1. **Is Chrome there?** On the server: `curl -s http://127.0.0.1:9334/json/version` answers a line with `"Browser"`.
   - No answer: `systemctl is-active behaviour-atlas-cdp-relay` must say `active` (if not:
     `sudo systemctl restart behaviour-atlas-cdp-relay`, then try again).
   - Still no answer, Chrome is not running. The movie watcher starts it on weekday evenings; to start it now, on the
     server (the options keep it drawing while the screen is locked):
     ```bash
     /mnt/c/Windows/System32/cmd.exe /c start "" "C:\Program Files\Google\Chrome\Application\chrome.exe" --user-data-dir="%USERPROFILE%\atlas-onedrive\profile" --remote-debugging-port=9334 --no-first-run --no-default-browser-check --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --disable-features=CalculateNativeWinOcclusion https://www.office.com/ < /dev/null
     ```
2. **The tunnel**, on your computer (`<server>` is your SSH name for the server):
   ```bash
   ssh -fN -L 9334:127.0.0.1:9334 <server>
   ```
3. **Sign in.** In your Chrome open `chrome://inspect/#devices`, *Configure…*, add `localhost:9334`. The server's tabs
   appear under *Remote Target*: *inspect* the SharePoint or Microsoft sign-in tab and sign in in the window that opens
   (Yale's sign-in and Duo on your phone). Then open the clinical workbook, the patient database and the movie folder
   once in that window, to check the account sees them.
4. **Check the jobs read again**, on the server:
   ```bash
   systemctl --user start admin-clinical-sync@production.service && echo "clinical workbook read"
   ```
   ```bash
   sudo systemctl start behaviour-atlas-patient-db.service && echo "patient database read"
   ```
5. **Close the tunnel** on your computer:
   ```bash
   pkill -f "9334:127.0.0.1:9334"
   ```

## When the server restarted

Windows restarts the server now and then for updates. Nothing comes back (Linux, the relay, Chrome, every job) until
the server's own Windows user signs in to Windows at the machine: there is no automatic sign-in and that account has
no administrator rights to set one. Only the holder of that Windows account can do that step.

## Tested

08-12-2026: step 1 on the server (Chrome answered, the relay active) and step 2 from a Mac (Chrome answered through
the tunnel, which was closed after). Not run: the command that starts Chrome (it was running), and steps 3 and 4
(the session was open and was left alone).
