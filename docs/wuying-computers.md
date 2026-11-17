# Wuying cloud computers

[English](./wuying-computers.md) | [简体中文](./wuying-computers.zh-CN.md)

Bots can use an existing [Wuying (无影)](https://www.aliyun.com/product/ecs/gws) Windows or Linux
cloud computer as their computer. They run commands (PowerShell on Windows, the desktop's shell on
Linux), read and write files, see the screen and use the mouse and keyboard there, and you can
watch or take over the screen inside Rakazo.

## How it fits together

| Part | What it does |
| --- | --- |
| ECD API (AccessKey) | Reads the desktop's state, starts it, and issues one-time screen logins |
| The desktop's MCP gateway | Runs commands, reads and writes files, takes screenshots, sends mouse and keyboard input |
| Wuying Web SDK | Draws the live screen in the computer panel, served by Rakazo at `/computer-screen/screen.html` |

Each bot computer's home is a folder on the desktop, `%USERPROFILE%\rakazo\<home>` on Windows and
`$HOME/rakazo/<home>` on Linux. The desktop's own disk keeps it. Computers share the desktop, so
Rakazo powers it off only when the last computer using it stops, and starts it again when one
needs it. Deleting a computer removes only its home folder, never the desktop.

As a task begins, Rakazo looks at the desktop and tells the bot what it runs: the system and its
version, the shell, the folder its commands start in, and which of `python3`, `python`, `node`,
`pip`, `pip3`, `npm`, `git`, `uv`, `ffmpeg`, `soffice` and `pandoc` (and `py` on Windows) a command would find. Install
what your bots need on the desktop, on the PATH of the user their commands run as, and they use it
without first spending steps finding out.

The desktop's disk is where a bot's files live. Rakazo also keeps a copy of each home, taken after
a bot's reply rather than before it, so a large workspace does not hold up the answer.

## Before you start

You need:

1. **A Wuying cloud computer** (Windows or Linux), created and **assigned to an end user**, such
   as a convenience user. Screen logins are issued for that user.
2. **A RAM user's AccessKey** allowed `ecd:DescribeDesktops`, `ecd:StartDesktops`,
   `ecd:StopDesktops` and `ecd:GetAuthCode` (Alibaba Cloud checks the screen login as
   `ecd:GetAuthCode`, not `appstream-center:GetAuthCode`). Keep it to those actions.
3. **The desktop's MCP gateway URL and bearer token**. The gateway must serve the
   `wuying-system-tool` tools (`process_exec`, `fs_*`, `screen_capture`, `input_*`, `app_start`).
4. **The Web SDK files**, which are not committed. Fetch the pinned release before you build or
   start the web app; the script checks each file's SHA-256:

   ```bash
   node scripts/wuying-web-sdk.mjs
   ```

## Set it up in Settings

Admins can switch new computers to Wuying without editing the environment.

1. Make yourself an admin: add your account's email to `RAKAZO_ADMIN_EMAILS` in `.env`, set
   `COMPUTER_SETTINGS_ENABLED=true`, and restart the API. The email must be verified.
2. Open **Settings → Computer**.
3. Under **New computers run on**, choose **Wuying**.
4. Fill in the desktop ID, end user ID, region (defaults to `cn-hangzhou`), AccessKey ID and
   secret, MCP gateway URL and MCP token, then **Save**.

Saving first checks that the AccessKey can see the desktop and issue a screen login and, when the
desktop is running, that the gateway answers. Nothing is saved if a check fails. The connection is
stored encrypted with the deployment's `ENCRYPTION_KEY`; the AccessKey ID, AccessKey secret and MCP
token are never shown again. To change other fields later, leave the secret fields blank and they
keep their saved values. A new MCP gateway URL needs all credentials entered again. Paste the URL
and token into their separate fields. The gateway must use HTTPS and a public address.

Choosing **Default** sends new computers back to `SANDBOX_PROVIDER` and deletes the
saved Wuying connection, so computers still on Wuying start again on the default the next time
they are used.

### Cloud computers each bot can choose

Below the deployment form, **Settings → Computer** shows every cloud computer an account can use
as a tile, and the **+** tile adds one. The first tile is the deployment's own computers (the admin's
choice above, or `SANDBOX_PROVIDER`): every account's bots can run there, and it is changed in the
deployment form, not here. Every account can add its own; no one else can read their connection.
Admins also see **Share with everyone** when they add one: a shared computer shows up for every
account, marked **Shared**, and only admins can change it. Select a tile to change it (blank secret
fields keep their saved values) or delete it; deleting is refused while a computer on it is running,
and its bots go back to the default Team Computer.

On the web, **Runs on** sits under the screen in a bot's **Computer** tab and picks the cloud
computer; the mobile app has it in the bot's settings. It appears once there is something besides
the default to choose. Bots in a space that
pick the same one share one Team Computer and home folder there. **Default** is the first cloud
computer the account added, else the deployment's computers; its tile is marked **Default**. Once an
account has its own, the deployment's computers become a choice too. A shared Space has one Team
Computer, its owner's, so bots there choose among the owner's cloud computers and the shared ones,
whoever changes the setting. Private Computers always use the deployment's computers. Choosing
another computer moves the bot, so stop its run and release the screen first. A Team Computer moves
the next time it starts; files it kept on the old desktop stay there.

Accounts add cloud computers only when the deployment has computers and `SANDBOX_PROVIDER` is not
`desktop` or `fake`.

An operator can also save a shared cloud computer from the server, without typing its keys into a
browser. Put what the form asks for in a file and pass it on stdin:

```sh
docker compose exec -T api node dist/cli/shared-cloud-computer.js admin@example.com < computer.json
```

```json
{ "name": "Ubuntu", "provider": "wuying", "values": { "desktopId": "ecd-...", "endUserId": "...", "regionId": "cn-hangzhou", "accessKeyId": "...", "accessKeySecret": "...", "mcpUrl": "https://.../mcp", "mcpToken": "..." } }
```

The email must be one of `RAKAZO_ADMIN_EMAILS`. The connection is checked and encrypted the way
the form's save is. Saving again under the same name changes that computer in place, so the bots
that chose it stay on it when its gateway token changes.

## Or set it up with environment variables

Set `SANDBOX_PROVIDER=wuying` and these, on both the API and the worker:

| Variable | Notes |
| --- | --- |
| `WUYING_ACCESS_KEY_ID` / `WUYING_ACCESS_KEY_SECRET` | The RAM user's AccessKey |
| `WUYING_REGION_ID` | Defaults to `cn-hangzhou` |
| `WUYING_DESKTOP_ID` | The cloud computer |
| `WUYING_END_USER_ID` | The end user it is assigned to |
| `WUYING_MCP_URL` / `WUYING_MCP_TOKEN` | The desktop's MCP gateway and its bearer token |

A connection saved in Settings takes precedence over these variables, for existing Wuying
computers too. Settings has no effect when `SANDBOX_PROVIDER` is `desktop` or `fake`.

## Linux desktops

A Linux desktop is added with the same fields. Rakazo asks the gateway for the desktop's home
folder and tells Windows from Linux by the answer, so there is nothing to choose.

Commands, files, the screen, the mouse and single keys use the same gateway tools as on Windows.
What differs on Linux:

- Commands run in the desktop user's own shell (`$SHELL`, or `/bin/sh` when it is not set).
- Files a bot's workspace marks executable get the executable bit.
- Key combinations such as Ctrl+C are pressed by `xdotool`, so the desktop needs an X11 session
  with `xdotool` installed. Combinations with the Super key work.
- Commands allowed longer than 50 seconds need `setsid`, and files over 192 KiB need `sha256sum`.
  Ubuntu has both.
- An attachment sent through an open screen is taken from the desktop's Downloads folder, as
  `xdg-user-dir` names it.

What does not work: **typing anything but ASCII**. The gateway's text input on Linux cannot type
Chinese, accents or emoji, so Rakazo refuses such text whole instead of typing part of it. Bots
can still put any text into a file with a command.

## Screen isolation

The pinned Web SDK's local mode loads `/computer-screen/sdk/ASP/container.html` inside the screen page.
The screen page is sandboxed without `allow-same-origin`, so its opaque origin cannot match a
runtime `frame-ancestors 'self'` policy. Only that exact runtime path omits ancestor restrictions
and Caddy's X-Frame-Options. Its CSP still denies app-origin connections, forms and objects and
keeps scripts sandboxed. It can be embedded by another site, but receives no credentials from the
server; the authenticated app supplies a short-lived screen login in the screen page's fragment.
Every other `/computer-screen/` path, including `screen.html`, requires same-origin ancestors and keeps
X-Frame-Options. The policy permits the SDK's exact MQTT script and embedded WebAssembly data
fetch. Only the nested runtime permits TLS WebSocket connections to `*.wuying.aliyuncs.com` on
any port, because the desktop ticket can pick a gateway port other than 443. MCP gateway ports
are independent.

### Upgrading existing installations

Screen assets now live under `/computer-screen/`. Run the SDK download command again before
building the web or desktop app; it writes the pinned files to the new directory. The browser
adapter source is bundled from `packages/adapters/src/wuying-screen/` by the web composition root.
API screen sessions contain fresh `wuying:` tickets, not saved static page paths; the client builds
the current screen page URL when it reads a ticket. No database URL backfill is needed. Reload an
already-open computer panel after upgrading; old static screen page links are not durable logins.

For an existing Caddy installation, replace the old `/wuying/sdk/ASP/container.html` exception with
`/computer-screen/sdk/ASP/container.html` in its active Caddyfile and reload Caddy as part of the
upgrade. Use the supplied configs as the reference, including for a custom Cloudflare config.
The updater recreates API, worker and web by default, so it does not reload Caddy automatically;
include `caddy` in `RAKAZO_UPDATE_SERVICES` or recreate it explicitly with the updated configuration.
An unchanged Caddy matcher would add X-Frame-Options to the new runtime and block its opaque frame.

## Limits

- **Private Computers share the desktop.** Wuying has no per-computer machine, so a Private
  Computer on Wuying runs on the same desktop and user account as every other computer
  configured with it.
- **One user account per desktop.** Every account that uses the same desktop, including every
  account left on the deployment default, shares its files, screen, input and command
  environment, including saved command credentials. A screen login opened for watching can also
  control the desktop outside Rakazo. Give each person their own desktop, or share one only
  with people you trust with each other's work.
- **One screen viewer at a time.** Wuying allows one session per end user. Opening the computer
  panel in a second browser, or the Wuying client, signs the other one out. Rakazo reconnects a
  dropped screen at most once every 30 seconds; after that, or in a background tab, it waits for
  **Retry screen**.
- **Gateway call limits.** Each call is capped at one minute, 16 KiB of command output and 1,000
  folder entries. Commands allowed longer than 50 seconds run detached, with output in
  `%USERPROFILE%\rakazo\.runs` (`$HOME/rakazo/.runs` on Linux) read back every second, so they
  still stream.
- **Keys.** Single keys go through the gateway. Chords such as Ctrl+A go through Windows
  SendKeys from a windowless script, about a second each; Windows-key chords are not available.
  On Linux chords go through `xdotool`.
- **Typing on Linux is ASCII only.** See [Linux desktops](#linux-desktops).
- **No snapshots** and no horizontal scrolling.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Computer panel stays blank | Run `node scripts/wuying-web-sdk.mjs`; the page needs `WuyingWebSDK.js` and `sdk/ASP/container.html` |
| Screen connects, then drops | Another viewer took the session; close the other panel or the Wuying client |
| `Could not reach the Wuying desktop` on Save | Check the AccessKey's permissions, the region and the desktop ID; a running desktop's gateway must answer |
| Chinese output is garbled on Windows | The command did not run through PowerShell; Rakazo switches PowerShell output to UTF-8, other shells keep the system code page |
| `The keys were not sent` on Linux | `xdotool` is missing, or the desktop session is not X11 |
| Settings has no Computer provider choice | Set `COMPUTER_SETTINGS_ENABLED=true` on the API; for the deployment form, also check `RAKAZO_ADMIN_EMAILS` and that the email is verified |
