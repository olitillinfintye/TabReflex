# TapReflex

A comic-book reflex party game. Lay 2–10 phones flat on a table, spot your icon on any of them, and tap it before the fuse burns out. It runs in the phone's browser; nothing to install.

## Play at home

```powershell
npm install
npm run build
npm start
```

Open http://localhost:3000, host a table, and scan the QR code with phones on the **same Wi-Fi**. If a phone cannot connect, allow Node.js through Windows Firewall on private networks.

Screens can only be kept awake over HTTPS. On home Wi-Fi, set each phone's auto-lock to 2 minutes or more.

## Develop

| Command | What it does |
|---|---|
| `npm run dev` | Server and app on port 3000, with live reload |
| `npm test` | Game rule and socket tests |
| `npm run bots -- K7MP 3` | Adds 3 bot players to table K7MP, for testing with few phones |

- `server/room.ts`: the game itself. It owns all timers and decides every hit and miss.
- `server/memory.ts`, `src/Memory.tsx`: Memory Match, plugged into the same table, seats and icons.
- `shared/rules.ts`: speeds, grace time and limits to tune.
- `shared/icons.ts`, `src/HeroIcon.tsx`: the ten icons and their colours.
- `src/Lobby.tsx`, `src/Board.tsx`, `src/Chrome.tsx`: the menu and lobby, play and results, top bar and dialogs.
- `src/assets/`, `src/styles.css`: the logo, backgrounds and theme. The icons come from Lucide, the lettering is Bangers.
- Solo Practice runs `server/room.ts` inside the browser, so it needs no server.

## Rules

- **Bomb**: one miss ends the round.
- **3 Lives**: a miss costs a heart; the last player standing wins.
- **Score**: 60 seconds, 100–300 points per hit, golden icons pay double, a miss costs 100.
- **Chaos**: Bomb rules, with two icons at once after turn 10.
- The host can play one mode or mix up to three:
  - with **3 Lives**, a miss costs a heart instead of ending the round; add **Bomb** and the first player to lose all three ends it;
  - with **Score**, the most points wins, but a player who blew up or ran out of hearts ranks below everyone still in;
  - **Chaos** adds double icons. It already includes Bomb's one-miss rule, so Bomb + Chaos plays like Chaos.
- **Strict** taps: touching a dark phone counts as a miss for the player whose icon is burning, because a phone cannot tell whose finger it was.

### Slow connections

A tap is judged by when the finger landed, on the clock of the phone it landed on. When a ring ends untapped, that phone tells the server, which waits up to 0.8 seconds (`MAX_TRAVEL_MS`) for a tap or that message. Reaction times leave out the network delay, limited by the phone's measured ping so a doctored client cannot claim impossible speeds.

### Memory Match

The host switches games with the tabs at the top of the lobby, or with one button on the results screen. Phones flash in order, each with its own note; the player whose turn it is taps them back in the same order. Patterns grow by one step per round.

- **Last hero**: one mistake and you are out, but your phone stays on the table as a tile.
- **Marathon**: 3–10 rounds; 25 points per right tap, plus 100 per step for a finished pattern.
- **Timed** gives 4.5 seconds per tap, falling to 3 by round 6. **Relaxed** has no limit.
- If a phone in the pattern drops out, the turn replays with a new pattern. The active player gets 5 seconds to reconnect.

## Host online

### Vercel

Import the repository; `vercel.json` holds all the settings. Vercel serves the app and runs `api/server.ts` as the game server.

- Tables live in the memory of one function instance. Vercel may send phones to different instances, mostly when several join at once, so the app retries up to 5 times before it shows "No table with that code". A guarantee would need a shared store such as Redis.
- The server runs in Paris (`cdg1`). Set `regions` in `vercel.json` to the region nearest your players: icons reach distant phones late, although each player still gets the full ring.
- Vercel closes every connection after 5 minutes. The app renews its connection between rounds to avoid a cut during play.
- A new deployment can close open tables.

### Any other host

Use the `Dockerfile` on any host that supports WebSockets and provides HTTPS. Run **one instance**: tables live in memory, so a restart closes them.

| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (default 3000, or the next free port if it is taken) |
| `PUBLIC_URL` | Address used in QR codes when opened on localhost |
| `TRUST_PROXY=1` | Set this behind a hosting proxy, so rate limits see real visitor addresses |

`/healthz` returns the number of open tables and connected phones.
