# Self-hosting

Instead of using scout.chatfieldrobotics.org, a team can run its own scouting
server on one computer in the pits or the stands. There are no accounts, no
internet is needed at the event, and nothing leaves your network.

It suits a single team that wants full control of its data. If you'd rather
not look after a server, use the hosted site.

## Install

You need a computer with [Docker](https://docs.docker.com/get-docker/) and
Docker Compose. Install before the event, while you still have internet. After
that everything runs offline.

```sh
curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
```

It asks for your team number, installs into `~/resonance-scouting`, starts
everything, and prints the addresses:

| What | Where |
| --- | --- |
| Dashboard | `http://<computer-ip>:8080` |
| Tablets | In the app choose **Self-hosted** and enter `http://<computer-ip>:8080` |
| Database admin | `http://localhost:5984/_utils`, user `admin`, password in `~/resonance-scouting/.env` |

Use the computer's address on the stands network, like `192.168.1.20`. Use
`http`, not `https`: browsers won't let an `https` page reach a plain `http`
server.

## Day to day

- **Update:** run the installer again. Reports and the admin password are
  kept.
- **Stop:** `cd ~/resonance-scouting && docker compose down`
- **Start again:** run the installer again, or `docker compose up -d` in the
  same folder.
- **Remove everything, including every report:**
  `cd ~/resonance-scouting && docker compose down -v`

Options such as the ports are environment variables (`TEAM`, `DASHBOARD_PORT`,
`COUCHDB_PORT`, `RESONANCE_DIR`). After the first install they live in
`~/resonance-scouting/.env`: edit that file and run the installer again.

## How it differs from the hosted site

- **No sign-in.** Anyone who can reach the server can read and add reports,
  which is the point on a trusted pit network. Don't open its ports to the
  internet.
- **Settings** on the dashboard holds the connection, who scouts matches, and
  the command to connect Parallax. There are no members, invites or tablet
  logins.
- **AI scouting** works with Parallax on a GPU you rent and run yourself. The
  Resonance agent writes to the server directly, so it has to run somewhere
  that can reach it, such as a laptop on the stands network. See
  [AI scouting with Parallax](ai-scouting.md#ways-to-run-it).

More detail, including what each file does, is in the
[self-hosting README](../selfhost/README.md).
