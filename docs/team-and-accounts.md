# Your team and accounts

Everyone has their own account, and each team has a private database that only
its members can open. This page covers joining a team, invites, and what
admins can do on [scout.chatfieldrobotics.org](https://scout.chatfieldrobotics.org/).

## Accounts

Sign up with **Google**, **GitHub**, or an **email and password** (at least 8
characters). You can change your name and password under
**Settings → Your profile**. Changing the password signs out every other
device that's signed in to the account.

You stay signed in on a device for as long as you keep using it. After 30 days
without connecting, it asks you to sign in again. Reports still waiting on it
are kept and upload once you do.

### Forgot your password?

On the sign-in page (or in the app), choose **Forgot your password?** and
enter your email. A reset link arrives from Resonance Scouting; it works once,
for an hour, and signs you in once you've chosen a new password. Every other
device signed in to the account is signed out.

No email after a few minutes? Check spam and the address you typed. Accounts
made with Google or GitHub have no password: sign in with those instead.
After a few wrong passwords in a row, sign-in from that device pauses for a
few minutes; other devices aren't affected.

## Joining a team

After signing up, enter your team number.

- The **first person** from a team registers it and becomes its admin. See
  [Getting started](getting-started.md).
- **Everyone after** asks to join. An admin approves the request under
  **Settings → Members**, where a count shows how many people are waiting. A tablet that
  was waiting starts uploading within a minute of the approval.
- **With an invite link** you join in one click, no approval needed.

## Inviting teammates

Admins can invite people by email from **Settings → Members**. The
email comes from `invite@scout.chatfieldrobotics.org` and has a link that:

- works once, for 7 days,
- lets the person sign in, or make an account, and join right away.

Pending invites are listed under the form, where you can send one again or
revoke it. A team can send up to 20 invite emails a day.

Anyone on the team can also share the **sign-up link** from the same card.
People who use it ask to join, and an admin approves them.

> [!NOTE]
> If an invite doesn't arrive, ask the person to check their spam folder, or
> send it again. When the site can't send email, it shows the link so you can
> send it yourself.

## Admins and members

| | Members | Admins |
| --- | --- | --- |
| See every report, pit note and AI result | ✓ | ✓ |
| Scout matches and pits | ✓ | ✓ |
| Approve join requests and send invites | | ✓ |
| Make others admins, or remove people | | ✓ |
| Rename the team | | ✓ |
| Make or reset the tablet login | | ✓ |
| Choose who scouts matches | | ✓ |
| Choose RunPod or your own computer for Parallax | | ✓ |
| Turn on the [faster video engine](own-gpu.md#a-faster-video-engine-experimental) and check its camera | | ✓ |
| Save cloud GPU keys, start and stop GPUs | | ✓ |
| Make Parallax agent keys, connect your own computer | | ✓ |

Make someone an admin, or back to a member, under **Settings → Members**. A team
always keeps at least one admin, so the only admin has to make someone else an
admin before leaving.

## Leaving or deleting a team

- **Leave:** **Settings → Members → Leave**. Coming back needs an admin's
  approval, or a new invite.
- **Delete the team:** when you're the last member, an admin can delete the
  team under **Settings → Team details**. This removes its database and every report
  in it, and can't be undone.

## Shared tablets

Team-owned tablets don't need anyone's personal account. They sign in with the
team's tablet login, which an admin makes under **Settings → Tablets**. See
[Tablets and the app](tablets.md#signing-in-with-cloud).
