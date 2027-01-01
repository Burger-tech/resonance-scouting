# Troubleshooting

Fixes for the common problems, from reports that don't reach the dashboard to
GPUs that are still billing.

## Reports

### A report isn't on the dashboard

Check the tablet's **Settings → Connection**:

- **3 waiting** (or any number): the tablet can't reach the server, usually
  because it's off Wi-Fi. The reports are safe on the tablet. Reconnect and tap
  **Sync now**.
- **Waiting for team:** the scout's account isn't on the team yet. An admin
  approves the request on the dashboard under **Settings → Members**.
- **On tablet:** no server is connected. With a self-hosted server, plug the
  tablet into the server computer by USB; otherwise choose **Connect a
  server**.
- **Synced:** the report has arrived. Check the dashboard's connection dot says
  **Live**, or reload the page.

### The tablet says "Sync issue"

The server turned the tablet away. On a shared tablet, this usually means the
tablet login was reset. Sign out under **Settings → Connection** and sign in
again with the new password. Reports on the tablet are kept and upload after
you sign back in.

If the message says the server refused a report, that one report is the
problem (for example, notes far too long). The tablet's other reports still
upload, and the team's reports still download; the refused one stays on the
tablet and is tried again each sync. The dashboard works the same way for
reports scouted in a browser.

If the message says it got a web page instead of the server's answer, the
Wi-Fi wants you to sign in or accept its terms first (common at venues and
hotels). Open a browser on the tablet, finish the Wi-Fi's sign-in page, then
tap **Sync now**. Reports stay on the tablet until the server itself confirms
it saved them.

### A tablet plugged into the server doesn't show up

For a self-hosted server's [USB sync](self-hosting.md#getting-reports-off-the-tablets),
check the dashboard's **Settings → Tablets over USB**:

- **Not running** or **Stopped:** the USB sync isn't running. On Linux, run the
  installer again (with `USB_SYNC=on` if it was turned off). On a Mac or
  Windows computer, start `resonance_usb.py`.
- **Tap Allow on the tablet:** unlock the tablet and tap **Allow** on the USB
  debugging prompt. Tick **Always allow** so it doesn't ask again.
- **The tablet isn't listed:** check that **USB debugging** is on (the app's
  **Settings → Connection** says), and try another cable: some only charge.
  Close Android Studio or any other `adb` on the server computer.
- **App not installed** or **No reports yet:** the tablet is fine; there's
  nothing to copy.

### A report scouted in a browser isn't on the dashboard

Look at the **Scout** page in the browser it was scouted in. **Waiting to
upload** means it's saved there but hasn't reached the database yet:

- It uploads by itself once that browser is back online (on a self-hosted
  server: on the server's Wi-Fi, or plugged in by USB if you scouted at
  `http://localhost:8080`). Tap **Retry now** to try straight away.
- Reports stay with the browser and the address they were saved at. Open the
  same one to upload them, and don't clear the browser's site data or use a
  private window until they've gone.

### The dashboard won't open without a connection

Open **Settings → Works offline** on that device while it's online:

- **Saving…** or nothing yet: stay on the dashboard for a moment after signing
  in, so it can save its copy.
- **Not at this address:** it's a self-hosted server on plain http. Use
  [Scouting in a browser](self-hosting.md#scouting-in-a-browser) over USB.
- **Not available:** this browser can't keep sites for offline use (a private
  window, for example). Use a normal window in Chrome, Safari, Edge or Firefox.

### I saved a report with the wrong team or match number

Once it has synced, an admin can correct it: open **Events → Reports** on the
dashboard, find the report and change it. Its event has to be the active one.
The old values stay in its history. If the report shouldn't exist at all, use
**Remove report** there instead; it can be restored later.
On a self-hosted server anyone on the dashboard can do this. See
[Reports and transfers](events.md#reports-and-transfers).

## The app

### Android won't install the app

- The first install from a browser needs permission: when Android asks, allow
  installs from that browser, then open the download again.
- The app needs Android 7 or newer.
- If Android says the app wasn't installed when you update, an older copy
  signed differently is in the way. Make sure every report has synced first,
  then uninstall the old app and install the new one.

### Google or GitHub sign-in doesn't finish

After signing in in the browser, switch back to the app if it didn't open by
itself. It finishes within a few seconds.

- **It keeps saying to finish signing in in the browser:** update the app
  (version 1.3.2 fixed this), then tap the sign-in button again.
- **"Sign-in didn't work: …"** in the browser or the app: tap the button to
  start again. Starting over is always safe.
- **"That account no longer exists"**: sign in again. You get a fresh account,
  so ask an admin to approve you on the team again.

### Settings shows a dot

An app update is out. See
[Updating the app](tablets.md#updating-the-app).

## Accounts and invites

### An invite email didn't arrive

Ask them to check their spam folder. An admin can send it again from
**Settings → Members** after a minute, or copy the link from there
and send it another way. A team can send up to 20 invite emails a day.

### An invite link says it can't be used

Invite links work once, for 7 days. Ask an admin to send a new one.

### Someone asked to join but you can't see the request

Requests show up on the dashboard under **Settings → Members** for admins only. Check
that they entered your team number, not another one.

## AI scouting

### The AI view is empty

- Check the **AI** page: the top says whether a video is being analysed, and
  why not if none is. Dashed matches have been played and are waiting. A match
  crossed out in yellow failed.
- Results arrive as matches finish, a few minutes after each match's video is
  posted on The Blue Alliance.
- Check the event key matches the event you're at.

### Matches were analysed again on another GPU

Update Resonance Desktop on your computer: older versions only skipped matches
that same computer had analysed. See
[Using more than one GPU at an event](ai-scouting.md#using-more-than-one-gpu-at-an-event).

### A run says "No GPU came up"

The message after it says why. Most of these fail before anything is rented,
so nothing is charged. The first one is the exception:

- **"… RunPod rented out never came online"** means RunPod gave the run a
  card, but the card never got a network address, so the runner couldn't
  reach it. A good card comes online in about 3 minutes. The runner waits 15
  minutes and then gives the card back, so you pay for those 15 minutes
  (about $0.35 for an RTX 5090). This is a problem on RunPod's side, and it
  sometimes keeps happening for one kind of card. Press **Start** again, or
  pick another card.
- **"required weight missing … yolo26n.pt"** means the runner's copy of
  Parallax is missing a small person detector. Runners now download it
  themselves when they start. On the hosted site, press **Start** again. On a
  runner of your own, restart the runner, or run
  `.venv/bin/python -c "from ultralytics import YOLO; YOLO('yolo26n.pt')"` in
  the Parallax folder.
- **No stock**: RunPod ran out of the card you picked. Pick another card, or
  **Any free 48 GB card**. See [Choosing a GPU](cloud-gpus.md#choosing-a-gpu).
- **The key**: save the RunPod key again under **Settings → AI insights → RunPod**.

### Start does nothing, and a yellow note says a card isn't free

The runner turned the run down before renting anything, so nothing was
charged. The note under **Cloud GPUs** says why. "RunPod has no L40S free right
now" means RunPod ran out of that card in the minutes after the list was
loaded (the list can be up to 5 minutes old). Pick another card, or **Any free
48 GB card**, and press **Start** again.

### The desktop app says WSL couldn't start Linux user services

Older versions said "systemd isn't on in this WSL distro" for this too. WSL
sometimes starts without its background services, or starts them where the app
can't reach them.

1. Open the latest Resonance Desktop. Under **Help**, press **Run checks**, then
   **Repair** next to **Linux services**. Setup also does this by itself.
2. If that doesn't work, open PowerShell and run `wsl --update`, then
   `wsl --shutdown`. The second command closes every WSL app, including Docker.
3. Press **Try again** in setup, or **Start** on **Home**. Finished downloads
   are kept.

### The GPU runner is gone after a restart

On Windows, open Resonance Desktop and press **Start with Windows** on **Home**,
then **Start**. If the button isn't there, the runner already starts with
Windows: it starts when you sign in, not before.

### The desktop app says it can't reach your team

The GPU runner is running, but the website isn't answering it.

1. Check the computer's internet connection.
2. If other sites load, look at **Help → Logs** in the app. **That agent key was
   revoked at** gives the time, and **Recently revoked** on the website, under
   **Settings → AI insights**, shows who did it.
3. Create a new key there. In the app, open **Settings → Team connection**, press
   **Change name or key…** and paste it. Nothing downloads again.

Match video and an AI account can each have their own key, even on one computer.
Two keys with the same name aren't duplicates: revoking either one disconnects
the program using it. To tell them apart, give each its own name. Making a new key
never turns off an old one.

### The computer runs out of memory during match video

Match video needs 32 GB of RAM. On Windows, WSL can take up to half of the
computer's memory by itself, so a browser or a game next to it can fill the rest.

1. Close games and browsers you don't need while matches are being analyzed.
2. If it froze and recovered, open **Help → Logs** in Resonance Desktop and choose
   the GPU runner. A line starting with **memory** says how full the runner's memory
   was and what was using it. No such line means something on the Windows side
   filled it: check Task Manager, sorted by memory.
3. Between matches, the runner restarts Parallax by itself when its memory is
   nearly full. The next match takes a little longer to start.
4. If **web.frc_judge.server** is using it, or matches slow down a lot halfway,
   the bumper reader is too big for the graphics card. Turn it off under
   **Settings → Bumper reader**. See [Bumper reader](own-gpu.md#bumper-reader).

### Windows won't open the installer

The installer isn't code-signed, so Windows may say it protected your PC. Check
that you downloaded it from the Resonance site, then choose **More info → Run
anyway**. On a school computer, an administrator may have turned that off.

### AI insights with a ChatGPT or Claude account stopped

The **AI** page says if the ranking isn't running, or which error it last had. The
program that ranks is separate from the one that analyses matches, so one can stop while
the other works. Open Resonance Desktop on that computer. **Home** shows the reason on
the account's card.

- **Usage limit was reached**: the plan's allowance ran out. It tries again
  every hour. ChatGPT may also have a lower limit set just for Resonance, under
  [usage settings](https://chatgpt.com/settings/usage). To keep getting rankings
  meanwhile, add [local AI as a backup](ai-scouting.md#insights-with-a-chatgpt-or-claude-account).
- **ChatGPT refused the request**: check at
  [usage settings](https://chatgpt.com/settings/usage) that Resonance may use your plan.
- **No account card on Home**: the account was disconnected on this computer. Connect it
  again. Until then the website shows the last error it reported.
- **Sign in again**: press **Change account** on **Home** and sign in. ChatGPT
  signs Resonance out if the computer is off for about a month.
- **Stopped** or **offline**: the computer is asleep, off, signed out or has no
  internet. Press **Start** if it says Stopped, and keep the computer awake.
- **Connected, but turned off**: choose **ChatGPT or Claude on a computer** in
  **Settings → AI insights** and press **Enable AI insights**. If Parallax runs on
  your own GPU, choose **Parallax on our own GPU + ChatGPT or Claude account**.
- **The Claude Code window doesn't open** on Linux: run `claude auth login` in a
  terminal. The app notices when you're signed in.

For more detail, choose **AI account** under **Help → Logs**, or open `log.txt` in `~/.config/Resonance/insights` on Linux or
`%LOCALAPPDATA%\Resonance\insights` on Windows. Don't share the other files in
that folder: they hold your sign-in and connection key.

### AI insights with an API key show an error

The **AI** page shows the reason, and it tries again after 10 minutes. Saving
the key again under **Settings → AI insights** retries right away.

- **Out of credit or over its rate limit**, or **needs billing**: add credit or
  raise the limit in your Claude or OpenAI account. A ChatGPT or Claude
  subscription doesn't count as API credit.
- **Rejected the API key**: the key was deleted or replaced. Make a new one and
  save it.
- **Can't use** the model: pick another model.
- **Waiting for scouting data**: nothing is wrong. Check the active event under
  **Events**; ranking starts with its first reports.

### A GPU stays on "Setting up" for a long time

The GPU is probably on a machine with slow internet: setup downloads about
7 GB, which takes 10 to 15 minutes on a fast one. If it's still setting up
after about 20 minutes, press **Stop**, then **Start** again to get a
different machine. See [Setup time](cloud-gpus.md#setup-time). If the GPUs
still aren't ready 90 minutes after **Start**, Resonance stops the run itself.

### Matches fail with "No calibration found"

Parallax couldn't work out where the event's main camera is. It tries again on
its own with later matches, twice. It usually fails when the camera moved
during the early qualification matches, or when they aren't on YouTube yet.
If every match keeps failing, press **Stop**, then **Start** again once more
qualification videos are out.

On [your own GPU](own-gpu.md), matches don't start until the main camera is
calibrated. The Event run card says why it isn't yet, and the runner tries
again every 10 minutes. If it keeps failing, open `http://localhost:8004/calibrate`
on that computer to calibrate the camera by hand.

### The faster video engine doesn't do any matches

The computer's section on the **AI** page says what
the [faster video engine](own-gpu.md#a-faster-video-engine-experimental) is waiting for,
and why each match went to Parallax.

- **"Ready. Nothing to do yet":** it works out where the camera is during the next
  match. A match that started before it was installed doesn't count.
- **"Waiting for you":** a team admin answers the camera question under the computer on
  the **AI** page.
- **It couldn't be installed:** the message says why. It tries again every hour, or
  straight away if you turn it off, wait a few seconds and turn it on. The details are in
  `~/.local/state/resonance-runner/fvs/logs/install.log` on that computer (inside WSL on
  Windows).
- **The switch is locked until the computer is updated:** the runner there is older than
  this feature. Updating the app isn't enough: the runner has to start and update too.
  [Follow these steps](own-gpu.md#a-faster-video-engine-experimental).
- **Its broadcast isn't one it knows:** nothing to fix. Turn it off for that event, so
  no time is lost trying.

### A match page shows no robot paths

Parallax couldn't tell which robot was which team, because nothing read the
bumper numbers. That happens when there's no Jev token and Parallax's own
reader isn't set up.

- **Cloud GPUs:** Parallax sets up its own reader on the GPUs when the team has
  no Jev token, so check the run's Parallax output for reader errors.
- **A runner renting RunPod GPUs from your own server:** it relies on Jev, so
  put `JEV_TYPESAFE_API_TOKEN` in Parallax's `.env`.
- **[Your own GPU](own-gpu.md):** in Resonance Desktop, open **Settings → GPU runner**. If
  Jev is one of the saved keys, press **Change video keys…** and replace the token, or turn
  on **Stop using Jev**. Otherwise press **Install again…**, which sets up the reader. If only parts of a match have no team, the
  [bumper reader](own-gpu.md#bumper-reader) is off or doesn't fit the card.

### GPUs are still billing after the event

Press **Stop** on the AI page, then look at your RunPod console to be sure
every GPU is gone. See [Cloud GPUs](cloud-gpus.md#safety-nets).

If a run ended in an error saying some GPUs may still be running, Resonance
keeps asking RunPod to terminate them (every few minutes) until RunPod confirms
they're gone. Until then the team can't start another run or change its RunPod
key, so the leftovers can't be lost track of. If [alerts](dashboard.md#alerts-in-discord-slack-or-email)
are on, the team hears when it starts and when it's done.

## Still stuck?

Open an issue on
[GitHub](https://github.com/Burger-tech/resonance-scouting/issues) with what you
tried and what you saw.
