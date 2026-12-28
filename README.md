# Minecraft AFK Bot — Doctor_Doom

## Server
- Primary hostname: `doomsday.mangoohost.live`
- Alternate IP: `145.241.206.229`
- Port: `25565` (both addresses)
- Username: `Doctor_Doom`
- Authentication: `offline`
- Timezone for logs: `Asia/Dhaka`

The bot tries the hostname first. After a connection error/disconnect (other than a server kick), it alternates to the alternate IP on the next attempt. After a kick, it retries the same address after 10 seconds.

## Behavior
- Connects immediately when the bot starts.
- If the server is offline/unreachable, retries every 10 seconds.
- If kicked or disconnected, waits 10 seconds and retries.
- No sleep schedule and no timed AFK breaks.
- After spawning, alternates forward/back/jump/idle actions while sneaking.
- Client view distance: 2.

## Run (Node.js 18+)
```bash
npm install
npm run check
npm start
```
Stop with Ctrl+C.

## Testing note
Local JavaScript syntax, JSON configuration, and ZIP integrity should be checked before use. A live server connection and protocol behavior must be tested by the user on the target server.
