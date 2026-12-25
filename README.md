# Potluck

Hand your AI agent's context to a teammate's agent, even after your own usage has run out.

When one person's Claude or Codex hits its limit mid-hackathon, Potluck packs up what they were doing and gives each
teammate the part they should finish. Everyone keeps their own account and their own agent.

![3D islands for Claude, ChatGPT and Gemini, with Viking longships between them](docs/islands.png)

- **No tokens to hand over.** Potluck reads the session log on your disk, so it works at zero usage.
- **An island for each AI.** Claude, ChatGPT, Gemini and Copilot users each live on their own island. Context for a
  neighbour is carried to the post; context for another AI goes by Viking longship.
- **See who can still work.** Every house has a chimney. It smokes while its owner has usage and goes cold when they run out.
- **Lifeboat.** When your AI hits its limit, Potluck notices and offers to pack up your session from the web page. You
  read and edit it, then send it.

- **Fair shares.** The open steps of your plan are divided among teammates who still have usage. More left, more steps.
- **You hear back.** Teammates mark their part done or stuck, with a note. You can get a notification or have it read aloud.
- **Desktop widget.** Your Claude usage always in view. It keeps your session packed, and sends it to your team when you
  hit your limit.

Reading a handoff does use the receiver's tokens, like any other text their agent reads.

## Start it

Node 22 or newer, nothing to install:

    npx -y github:aa123480/potluck serve

or, from a copy of this repo, `npm start`.

Just looking? Open the page and press **Try the demo**. It runs in your browser with made-up teammates.

**No server?** Run it on a laptop and get a public `https` address for the day, free and without an account. This needs
[cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) installed:

    npx -y github:aa123480/potluck serve --public

Keep that laptop awake and online. The address changes each time you start it, and teams must then be started again.

Open the printed address, create an island and send your team the invite link. Teammates must be able to reach that
address: use the "Same network" one, or put an HTTPS tunnel in front of port 4321 (campus Wi-Fi often blocks direct
connections). Prefer HTTPS, because plain HTTP can be read by others on the network.

## Host it yourself

There is no shared Potluck server: everyone runs their own, and nothing connects to the author's. Any computer that stays
on will do, such as a Linux box or a Mac mini.

**1. Get the code.** You need git and Docker ([Docker Desktop](https://docs.docker.com/desktop/) on a Mac).

    git clone https://github.com/aa123480/potluck
    cd potluck

**2. Choose an owner password**, 12 characters or more, and put it in a file named `.env` in that folder:

    POTLUCK_OWNER_KEY=a-long-password-only-you-know

Only someone with this password can start a team on your server. People you send an invite link to can join that team, and
nobody else can get in. Without the password, anyone who finds the address can start teams.

**3. Start it**, using a free Tailscale account for the public HTTPS link:

    docker compose run --rm --entrypoint "sh /config/login.sh" tailscale
    docker compose up -d --build

The first command prints a link; open it to approve the machine. It is needed only once. Potluck is then at
`https://potluck.<your-tailnet>.ts.net`; teammates do not need Tailscale. Only Potluck is put online, not the rest of your
computer. If Funnel is off for your tailnet, `docker compose logs tailscale` says how to turn it on.

On a Mac, turn on "Prevent automatic sleeping when the display is off" (System Settings, Energy) and let Docker Desktop
start when you sign in.

**Without Docker or Tailscale**, for a home or office network:

    POTLUCK_OWNER_KEY=a-long-password-only-you-know npx -y github:aa123480/potluck serve

Add `--public` for a temporary public address, as above. Teams are then kept in `~/.potluck/server-data`.

Update with `git pull && docker compose up -d --build`. Teams are kept in the `potluck_data` volume, which
`docker compose down -v` deletes.

Behind another proxy, set `TRUST_PROXY=1` so rate limits apply per visitor. Set it only when every request comes through
that proxy. `POTLUCK_MAX_MB` caps the handoffs stored by all teams together (default 2048). Hosts that stop or copy the
process between requests, such as Vercel functions, will not work: Potluck keeps connections open and saves to disk.

## Connect a computer

In the web app choose **Connect my computer** and run the two lines in your project folder. The second one prints the
line that adds Potluck to Claude Code, Codex, Gemini CLI or Copilot CLI.

If something doesn't work, run `node ~/.potluck/potluck.mjs doctor` in your project folder. It checks everything and says
how to fix what is wrong.

To run the tool from GitHub and not from the server you are joining, use one line instead (needs git):

    npx -y github:aa123480/potluck join https://the-server CODE

## The widget

![The widget: a house on Claude island, its usage, and a handoff about to sail](docs/widget.png)

A small window for Windows and macOS that stays on top. The chimney smokes while you have Claude usage left. It also shows
the steps of your current Claude Code task.

**Get it** from the [latest release](https://github.com/aa123480/potluck/releases/latest):

| Your computer | File |
|---|---|
| Windows | `Potluck-Widget-Setup-…-x64.exe` (`arm64` for Snapdragon PCs) |
| Mac with an M chip | `Potluck-Widget-…-arm64.dmg` |
| Mac with an Intel chip | `Potluck-Widget-…-x64.dmg` |

Install a newer version over the old one; your projects and settings stay. It is not signed, so the first start needs a yes:

- **Windows** says it protected your PC. Choose **More info**, then **Run anyway**.
- **Mac**: drag it to Applications and open it. When macOS refuses, open System Settings, **Privacy & Security**, scroll
  down and choose **Open Anyway**.

From a copy of this repo, `npm run widget` starts it, and `npm run dist:win` or `npm run dist:mac` inside `widget/` builds an
installer. Pushing a tag such as `v0.7.3` makes GitHub build both, install and use them on real Macs and Windows PCs
(`widget/scripts/try-app.mjs`), and publish them only if that works.

**Connect it:** on the island page choose **Connect my computer**, then **Open in the Potluck widget** (needs the installed
widget; otherwise paste the "join" line into it). Projects already connected with the command line show up by themselves.

**What it does for each connected project**

- **Stores** your last Claude Code session with its uncommitted changes in `~/.potluck/packs/`, refreshed every few minutes
  while you work. This stays on your computer.
- **Sends** it when you reach your 5-hour or weekly limit. A one-minute countdown shows who gets it, with **Send now** and
  **Don't send**. Open steps of Claude's plan are divided among teammates who still have usage. Each limit sends at most once
  per project, and only if you used the session in the last half hour.
- **Receives**: a teammate's context brings the widget forward. **Pick up** saves it in the project and copies a prompt for your agent.
- **Tells the island** how much of your 5-hour limit is used, for as long as the widget runs.

In its settings you can make it ask first, never send, or not show your usage. An automatic handoff is not reviewed by
anyone, so remember that removing keys and passwords is best effort.

For exact numbers it asks Anthropic once a minute with the login Claude Code saved on your computer (`claude auth login`),
which goes nowhere else. If that login has expired, it runs one tiny `claude -p` so Claude Code renews it, at most every 30
minutes. Without a login you see an estimate marked `~`, which never triggers a handoff; Claude Code's own "limit reached"
message does.

## Hand over

Out of usage? Keep your agent's window open and choose **Pack up my session** in the web app, or run this. It reads your last session from disk and uses no AI:

    node ~/.potluck/potluck.mjs share --out --part "ben=finish the login form" --part "cy=write the tests"

It sends your first request, the recent conversation, edited files, plan, branch and uncommitted changes. That includes
new files git doesn't know about yet, but not ones that look like they hold secrets. You see a preview first. If you still have usage, just ask your agent to "share this with Ben using Potluck"; its own summary is
usually better.

To pick up, ask your agent to "get my Potluck handoff and continue with my part", or run
`node ~/.potluck/potluck.mjs pull`. Files land in `.potluck/`, which is kept out of git.

When you finish, or can't, tell the sender. Your agent can do this too:

    node ~/.potluck/potluck.mjs done 3 --note "Form works, pushed to login"
    node ~/.potluck/potluck.mjs stuck 3 --note "Which password rules do you want?"

## Good to know

- Code still travels through GitHub. Potluck warns you about commits you have not pushed.
- Everyone on the island can read every handoff. Anyone with the invite link can join.
- Teams started over `https` are end-to-end encrypted. The key is the end of the invite link, so send all of it.
  [SECURITY.md](SECURITY.md) says what the server can still see.
- Common key and password formats are removed, but that cannot catch everything. Read the preview.
- Tool output is never included. Files such as `.env` and private keys are refused.
- While your agent is open, teammates see your branch and the names of files you are changing.
- The server keeps rooms in `data/` and deletes them after 14 days without activity.
- **Pack up my session** lets the web page ask your computer for its last session, and the server supplies that page, so
  whoever runs the server must be someone you trust. Connect without `--lifeboat` to turn it off; `share` always works.
- Session logs are private formats and may change. Without one, Potluck still sends git state and your note.

## What has been tested

| | Receive a handoff | Share from its session log |
|---|---|---|
| Claude Code | real run | real log |
| Codex | real run (Windows and macOS) | real log (macOS) |
| Copilot CLI | not yet | sample log, modelled on a real one |
| Gemini CLI | not yet | sample log, from its source code |

Encryption is covered by the tests and by a run with two browsers and the commands the page shows. It has not had an
independent security review.

The installed widget is tested on Windows and macOS, Intel and ARM: joining from a link, an automatic handoff at the limit, and
picking one up. Spotting a usage limit is tested with sample log entries, not a real limit. If it misses one, press **I'm out of usage**.

## The 3D map

Drag to look around, scroll or pinch to zoom, double-click to reset. It is drawn with [three.js](https://threejs.org) (MIT), bundled
in `public/three.js`; `vendor/three.entry.js` says how to rebuild it. Without WebGL the map is left out and everything else works.

The mascots and logos belong to Anthropic, OpenAI, Google and GitHub. They only show which AI a teammate uses; Potluck is not
made or endorsed by any of them.

## Similar projects

[Coopagents](https://github.com/Weichenleeeee123/coopagents) lets teammates' agents talk to each other directly through
MCP, with the agents writing the messages. Potluck's focus is the moment an agent can no longer write anything.

## Feedback

Tried it? [Tell us how it went](https://github.com/aa123480/potluck/issues/new?template=feedback.md), good or bad.

## License

[MIT](LICENSE). The widget in `widget/` is [Apache-2.0](widget/LICENSE). Bundled three.js is MIT, copyright its authors.

`npm test` runs the tests. The widget lives in `widget/` and uses the same `public/potluck.mjs` as the command line. [PROTOCOL.md](PROTOCOL.md) describes the API.
