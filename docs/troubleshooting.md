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
  approves the request on the dashboard under **Settings**.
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

### I saved a report with the wrong team or match number

Saved reports can't be changed yet. Let your lead scout know so they can
discount it, and double-check the numbers before saving next time.

## The app

### Android won't install the app

- The first install from a browser needs permission: when Android asks, allow
  installs from that browser, then open the download again.
- The app needs Android 7 or newer.
- If Android says the app wasn't installed when you update, an older copy
  signed differently is in the way. Make sure every report has synced first,
  then uninstall the old app and install the new one.

### Settings shows a dot

An app update is out. See
[Updating the app](tablets.md#updating-the-app).

## Accounts and invites

### An invite email didn't arrive

Ask them to check their spam folder. An admin can send it again from
**Settings → Invite teammates** after a minute, or copy the link from there
and send it another way. A team can send up to 20 invite emails a day.

### An invite link says it can't be used

Invite links work once, for 7 days. Ask an admin to send a new one.

### Someone asked to join but you can't see the request

Requests show up on the dashboard under **Settings** for admins only. Check
that they entered your team number, not another one.

## AI scouting

### The AI view is empty

- Check the **GPU** page: is a run going, and is Parallax working through
  matches?
- Results arrive as matches finish, a few minutes after each match's video is
  posted on The Blue Alliance.
- Check the event key matches the event you're at.

### GPUs are still billing after the event

Press **Stop** on the GPU page, then look at your RunPod console to be sure
every GPU is gone. See [Cloud GPUs](cloud-gpus.md#safety-nets).

## Still stuck?

Open an issue on
[GitHub](https://github.com/Burger-tech/resonance-scouting/issues) with what you
tried and what you saw.
