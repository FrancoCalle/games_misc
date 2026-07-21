# The Knock Room

A compact, server-authoritative website for playing standard two-player Gin Rummy from separate browsers or devices. It includes durable accounts and games, private player views, live table updates, complete round scoring, and a responsive card-table interface.

## Run it

Requirements: Node.js 22.5 or newer. There are no third-party runtime dependencies.

```bash
npm start
```

Open `http://localhost:4175`. For two devices on the same network, leave the default `HOST=0.0.0.0` binding in place and open `http://<computer-lan-ip>:4175` on each device. The host may need to allow port 4175 through its firewall.

Configuration:

```bash
PORT=8080 DATABASE_PATH=/path/to/gin-rummy.sqlite npm start
```

For an internet deployment, put the app behind an HTTPS reverse proxy and persist the directory containing `DATABASE_PATH`.

## Deploy for phone access

GitHub Pages cannot host this application because login, private hands, live turns, and SQLite all require the Node server. The included Render Blueprint deploys the full application instead:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/FrancoCalle/games_misc)

The default Blueprint uses Render's free web-service tier so it can be tested from a phone without starting a paid resource. Free Render services sleep after inactivity and have an ephemeral filesystem, so accounts and matches can reset after a sleep, restart, or deployment.

For durable hosting, change the service to a paid Starter instance, attach a 1 GB persistent disk at `/var/data`, and set:

```text
DATABASE_PATH=/var/data/gin-rummy.sqlite
```

Render provides the public HTTPS `onrender.com` address and uses the `PORT` environment variable automatically.

## Play flow

1. For immediate play, enter a nickname under **Join as a guest**. No password is required. Registered accounts remain available for longer-lived identity.
2. A guest can leave the code blank, enter the lobby, select **New game**, and share the six-character table code.
3. The other player enters a nickname and that code directly on the landing page, then selects **Join table as guest**.
4. The table starts immediately. Updates arrive live; refreshing or reconnecting on the same device restores the session. Guest sessions last 24 hours.

Only the signed-in player's hand is sent to their browser during play. The opponent receives only the legal public state: card count, score, dealer/turn, stock count, face-up discard, and public action history. Both hands are revealed when a round is scored.

## Rules implemented

- 52-card deck, ten cards per player; aces are low and face cards count 10.
- The non-dealer may take or pass on the opening upcard, then the dealer gets the same choice. If both pass, the non-dealer draws from stock.
- Each turn draws from stock or the face-up discard, then discards. A picked-up discard cannot be returned immediately.
- Sets and same-suit runs are found automatically. A player may knock after a discard leaves 10 or fewer deadwood points.
- The defender's best meld arrangement and legal layoffs are applied automatically.
- Gin earns the defender's deadwood plus 25. A normal knock earns the deadwood difference. A tie or lower defender total earns the defender the difference plus a 25-point undercut bonus.
- A round ends without points when only two stock cards remain. The dealer alternates each round. First to 100 wins the match.

## Verification

```bash
npm test
npm run test:browser
```

The unit/API suite covers meld analysis, gin, undercuts, chained layoffs, opening order, invalid moves, match completion, stock exhaustion, authentication, persistence, private card responses, and synchronized turn play. The browser check launches two isolated Chromium contexts and completes registration, logout/login, table creation, join, two opening passes, a private draw, and a synchronized discard at desktop and mobile sizes.

The browser check uses the Playwright installation available in this development environment. If its Chromium path differs, set `CHROMIUM_PATH` before running it.
