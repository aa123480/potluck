# Potluck protocol

A **relay** (`server.mjs`) hosts rooms and serves the web app. The **CLI** (`public/potluck.mjs`) runs on each person's
computer: it packs up what they and their agent were doing and sends it to teammates, whose own agents read it.
No agent is ever run on someone else's behalf, and no provider login leaves anyone's computer.

Node >= 22, built-ins only. JSON bodies. `Authorization: Bearer <token>`. Errors are non-2xx with `{ error }`.

```
Room    { code, name, goal, repo, encrypted }
Member  { id, name, handle, seat: 0-7, online, linked, agent: "claude"|"codex"|"gemini"|"copilot"|"cursor"|"other"|"",
          working, widget, outOfUsage, usage: { pct: 0-100, resetsAt: ms|null } | null, git: { branch, commit, ahead, changed: [path] } | null, seenAt }
Message { id, ts, from: memberId|null, kind: "chat"|"system", via: "web"|"agent", text }
Handoff { id: 1,2…, ts, from, title, agent, branch, commit, auto, size, files: [{ name, size }],
          to: [{ member, part, status: "waiting"|"picked"|"stuck"|"done", note, ts }] }
Packet  { body: markdown, files: [{ name, data: base64 }] }
```
`online`: a browser tab or agent session is open. `linked`: a computer is connected. `working`: an agent session
(the CLI's MCP server) is open right now. `widget`: the desktop widget is connected; that alone does not make someone online.
`usage`: how much of their 5-hour Claude limit is used, known only while the widget is connected and never saved. `auto`: built from the session log rather than written by a person or agent.

| Call | Auth | Body → response |
|---|---|---|
| `GET /api/server` | – | → `{ private }`; true when only the owner can start teams |
| `POST /api/rooms` | – | `{ name, goal?, repo?, memberName, agent?, ownerKey? }` → `{ code, token, memberId }`; 403 on a private server without the right `ownerKey` |
| `GET /api/rooms/:code` | – | → `{ name, goal, members: [name] }` |
| `POST /api/rooms/:code/join` | – | `{ memberName, agent? }` → `{ code, token, memberId }` |
| `POST /api/pair` | web | → `{ pair, expiresAt }` single use, 15 min |
| `POST /api/link` | – | `{ pair }` → `{ token, memberId, handle, roomName }`; replaces the previous computer |
| `DELETE /api/link` | web | disconnects your computer |
| `PATCH /api/room` | any | `{ name?, goal?, repo? }` → Room |
| `PATCH /api/me` | any | `{ agent?, outOfUsage?, git?, usage? }` → Member; `usage` only from your computer |
| `POST /api/pack` | web | asks your own computer to pack up its last session → `{ id }` |
| `POST /api/pack/:id` | your computer | `{ title, body, files, warnings, steps, agent, branch, commit }` or `{ error }` |
| `POST /api/messages` | any | `{ text }` → Message |
| `POST /api/handoffs` | any | `{ title, body, files?, to: [{ member: id or handle, part? }], agent?, branch?, commit?, auto? }` → Handoff |
| `GET /api/handoffs/:id` | any | → `{ handoff, packet }` |
| `POST /api/handoffs/:id/status` | recipient | `{ status: "picked"|"stuck"|"done", note? }` → Handoff; `stuck` needs a note |
| `DELETE /api/handoffs/:id` | sender | removes it and its files |
| `POST /api/events` | any | SSE (`GET` works too, but Cloudflare's free tunnels hold it back); `?agent=1` marks an agent session, `?widget=1` the widget |

`agent` decides which island someone lives on. An agent session sets it when it starts.

The lifeboat: `POST /api/pack` sends `{ type: "pack", id }` to your agent session, or to your widget if none is open. Its answer goes only to your own browser
tabs as `{ type: "packed", id, draft }`, is not stored, and reaches the team only if you then send it as a handoff. A computer
refuses unless it was connected with `--lifeboat`.

## Encrypted rooms

A room made with `encrypted: true` accepts no private content in the clear. A sealed value is `"e1." + base64url(iv ‖
AES-256-GCM ciphertext)` of JSON, with `"<room code>:<kind>"` as additional data. The key never reaches the relay: it
is the part after the dot in `#join=CODE.KEY` and in `join <server> PAIR.KEY`.

| Call | Body | Sealed JSON (kind) |
|---|---|---|
| `POST /api/messages` | `{ sealed }` | `{ text }` (`message`) |
| `PATCH /api/me` | `{ git: { sealed } }` | the git object (`git`) |
| `POST /api/handoffs` | `{ to: [{ member, part }], agent?, auto?, sealed: { head, packet } }` | `head` `{ ref, title, branch, commit, size, files }` (`handoff`), `packet` `{ ref, body, files }` (`packet`), each `part` `{ ref, text }` (`part`) |
| `POST /api/handoffs/:id/status` | `{ status, note: sealed }` | `{ status, text }` (`note:<handoff id>`) |
| `POST /api/pack/:id` | `{ sealed }` | the draft, or `{ error }` (`draft`) |

`ref` is random and the same in every piece of one handoff. Clients that hold a key ignore anything unsealed except
the relay's own system messages. The relay's answers carry `sealed`, `head` and `packet.sealed` back unchanged.

Limits: 8 people per room, 12 MB per handoff, 100 MB per room. Everyone in a room can open every handoff.

Events: first `{ type: "snapshot", you, room, members, messages, handoffs }`, then `room`, `member`, `message`,
`handoff` (each carrying the object under the same key) and `handoff-deleted { id }`. Lines starting `:` are heartbeats
every 15 s. Read the stream with `fetch`, not `EventSource`, so the token stays in a header.
