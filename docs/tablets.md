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
| **Self-hosted** | Your own server in the pits. Enter its address, for example `http://192.168.1.20:8080`. No sign-in. See [Self-hosting](self-hosting.md). |
| **Set up later** | Scout now and keep reports on this tablet. Connect a server later from **Settings → Connection**. |

### Signing in with Cloud

There are two ways in, depending on whose device it is.

- **A scout's own phone or tablet:** sign in with their own account (Google,
  GitHub or email), then enter the team number and ask to join. Scouting works
  right away while they wait: reports stay on the device and upload once an
  admin approves them.
- **A shared team tablet:** tap **Use a tablet login** and enter the team's
  tablet login. The username is `team-<your number>-sync`, for example
  `team-9068-sync`.

An admin makes the tablet login on the dashboard under **Settings → Tablets**.
The password is shown once, so copy it onto each shared tablet then. If you
reset it later, enter the new password on each tablet that uses it.

## Set the scout's name

Reports carry the scout's name. Set it under **Settings → This tablet**, or tap
**Change** next to the name at the bottom of the match form. The app remembers
it for the next report.

## Syncing

Reports upload in the background: right after you save, every minute, and
whenever the app opens. **Settings → Connection** shows where things stand and
has a **Sync now** button.

| Status | Meaning |
| --- | --- |
| **Synced** | Everything on this tablet has reached the team. |
| **Syncing…** | Uploading right now. |
| **On tablet** | No server is connected. Reports are kept on the tablet. |
| **3 waiting** | Reports that couldn't upload yet, usually no Wi-Fi. They go up on their own once the server is reachable. |
| **Waiting for team** | Signed in, but not on a team yet, or still waiting for an admin to approve. |
| **Sync issue** | The server answered with an error. See [Troubleshooting](troubleshooting.md). |

The tablet also downloads the team's other reports, pit notes and AI results
for its own team board and team pages. Those stay in memory only: the only
reports stored on a tablet are the ones its own scouts made.

## Updating the app

Open **Settings → App updates** and tap **Check for updates**. When a new
version is out, Settings shows a dot, and you can update and install from
there. The app checks that the download matches the release before
installing it. Updating needs internet; scouting doesn't.

## Signing out

**Settings → Connection → Sign out of this tablet.** Reports on the tablet are
kept. Any that haven't uploaded yet stay on the tablet and upload after you
sign in again.
