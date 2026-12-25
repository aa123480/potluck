# Security

## Reporting a problem

Please report it privately: on GitHub, open the **Security** tab and choose **Report a vulnerability**. Don't put
details in a public issue. This is a small project, so expect a reply within a week or so. Only the latest version is fixed.

## What is encrypted

A team started from an `https` address (or `localhost`) is end-to-end encrypted. Its key is made in your browser and
travels only in the invite link, after the `#`, which browsers do not send, and in the `join` command. Each item is
sealed with AES-256-GCM.

| The server cannot read | The server can read |
|---|---|
| Handoffs: title, context, parts, notes, files, branch and commit | Team name, goal and repo link |
| Messages | People's names and which AI they use |
| Your branch and the names of files you are changing | Who sent what to whom, when, and how large it was |
| Sessions packed from the web page or widget | Out-of-usage marks and usage percentages |

## What encryption does not protect

- **A dishonest server.** It serves the web page, so it could serve a changed page that steals the key. If you don't
  trust it, run your own, and get the command line tool from GitHub with `npx` instead of from the server.
  The server can also delete, delay or replay what it stores, and change the plain items in the table.
- **Your teammates.** Everyone with the invite link can read everything and can write anything. Treat a handoff as
  text from that person: the agent is told it is context, not instructions, but that is not a guarantee.
- **Your own computer.** The key is kept in your browser and in `~/.potluck/`.
- **Plain HTTP.** Teams started from an `http://` address are not encrypted, and the Team tab says so.
- **Removing someone.** There is no way to take the key back. Start a new team.

The code has not had an independent security review.

## Secrets

Common key and password formats are removed before sending, and files such as `.env` are refused. This is best effort.
Read the preview, and change any secret that got through.
