# Tablets and the app

Scouts use the Resonance Scouting app on Android tablets and phones (Android 7
or newer). Every report is saved on the device first, so scouting never waits
on Wi-Fi.

## Install the app

On the tablet, open
[scout.chatfieldrobotics.org/app](https://scout.chatfieldrobotics.org/app/) in
the browser and download the app. The link always points to the newest
version.

The first time, Android asks you to allow installs from the browser. Allow it,
then go back and open the download.

## Connect it to your team

The first time the app opens, it asks where reports go.

| Choice | What it's for |
| --- | --- |
| **Cloud** | Your team on scout.chatfieldrobotics.org. Most teams want this. |
| **Self-hosted** | Your own server in the pits. Enter its address, for example `http://192.168.1.20:8080`. No sign-in. It syncs over Wi-Fi, or over USB when plugged into the server computer. See [Self-hosting](self-hosting.md). |
| **Set up later** | Scout now and keep reports on this tablet. Plug it into a self-hosted server's computer by USB to copy them over, or connect a server later from **Settings → Connection**. |

### Signing in with Cloud

There are two ways in, depending on whose device it is.

- **A scout's own phone or tablet:** sign in with their own account (Google,
  GitHub or email), then enter the team number and ask to join. Scouting works
  right away while they wait: reports stay on the device and upload within a
  minute of an admin approving them.
- **A shared team tablet:** tap **Use a tablet login** and enter the team's
  tablet login. The username is `team-<your number>-sync`, for example
  `team-9068-sync`.

**Google and GitHub** sign-in opens a browser page. Once you've signed in there,
the browser hands you back to the app. If it doesn't, switch back to the app
yourself (from recent apps or the app icon): it finishes signing in on its own
within a few seconds. You have 10 minutes from tapping the button. If the
sign-in fails in the browser (for example you cancelled it), the app says why;
tap the button to try again.

An admin makes the tablet login on the dashboard under **Settings → Tablets**.
The password is shown once, with a setup code beside it. On each shared tablet,
tap **Use a tablet login → Scan setup code** and photograph the code to fill in
the login, or type it. If you reset it later, scan or enter the new password on
each tablet that uses it. Anyone who sees the code can sync as the team, so
close the page once the tablets are set up.

## Set the scout's name

Reports carry the scout's name. Set it under **Settings → This tablet**, or tap
**Change** next to the name at the bottom of the match form. The app remembers
it for the next report.

## Find a team during a match

On **Overview**, tap a team in the rankings or a recent report to open that
team’s details. Use Android Back to return to your search. **All teams** opens
the full board. Searching the **Teams** tab keeps each team’s event rank.

The team chart shows auto and teleop ratings. Swipe across a long chart to
see later matches. Scroll down to **Match history** for notes and robot status.

## Event assignments

After the coordinator [sets up an event](events.md), sync each tablet to get
the schedule, rotations and custom questions. These stay on the tablet when
it restarts offline. Check the event and assigned seat in Scout. The tablet
reports its readiness, battery and upload queue to the coordinator on sync.
Use **Settings → QR transfer** to copy a local report to another dashboard.

## Syncing

Reports upload in the background: right after you save, every minute, whenever
the app opens, and when you plug in a cable. **Settings → Connection** shows
where things stand and has a **Sync now** button.

| Status | Meaning |
| --- | --- |
| **Synced** | Everything on this tablet has reached the team. |
| **Synced over USB** | Plugged into a self-hosted server's computer, and everything on this tablet is on the server. |
| **Syncing…** | Uploading right now. |
| **On tablet** | No server is connected. Reports are kept on the tablet. **On tablet · 3** counts the ones no server has yet. |
| **All copied** | No server on Wi-Fi, but every report has been copied over USB. |
| **3 waiting** | Reports that couldn't upload yet, usually no Wi-Fi. They go up on their own once the server is reachable. |
| **Waiting for team** | Signed in, but not on a team yet, or still waiting for an admin to approve. |
| **Sync issue** | The server answered with an error. See [Troubleshooting](troubleshooting.md). |

### No Wi-Fi? Use USB

With a self-hosted server, reports get off the tablet through a USB cable: plug
it into the server computer and they copy over within seconds, app open or not.
It needs **USB debugging** turned on once; **Settings → Connection** in the app
shows whether it is and opens the right screen. See
[Getting reports off the tablets](self-hosting.md#getting-reports-off-the-tablets).

### What the tablet downloads

The tablet also downloads the team's other reports, pit notes and AI results
for its own team board and team pages, for the active event only. Those stay in
memory: the only reports stored on a tablet are the ones its own scouts made.

A teammate's robot photo loads when you open that team, so it needs the server
at that moment. The last few you looked at stay until the app closes.

## Updating the app

Open **Settings → App updates** and tap **Check for updates**. When a new
version is out, Settings shows a dot, and you can update and install from
there. The app checks that the download matches the release before
installing it. Updating needs internet; scouting doesn't.

## Signing out

**Settings → Connection → Sign out of this tablet.** Reports on the tablet are
kept, and they stay your team's: any that haven't uploaded yet upload when the
tablet is signed in to your team again. If the tablet is handed to another team
(or a different server), it never uploads your reports there, only the ones
scouted after.
