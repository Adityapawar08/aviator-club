# Aviator Club — playable virtual-coin multiplayer demo

## Run locally

1. Install Node.js LTS.
2. Open this folder in a terminal.
3. Run `npm install`.
4. Run `npm start`.
5. Open `http://localhost:3000`.

To use another phone on the same Wi-Fi, find the computer's IPv4 address with `ipconfig` and open `http://YOUR-IP:3000` on the phone. Keep the server running. Windows Firewall may need to allow Node.js on Private networks.

## Included

- Shared server-driven rounds and crash history.
- Username/password registration and login (passwords hashed with Node scrypt).
- 10,000 starting virtual coins per new account.
- Two independent bet slots per player per round.
- Server-side stake deduction, cash-out and crash-loss settlement.
- Account balances saved in `data.json` on the server.
- Responsive mobile interface.

## Important limitations

This is an educational/demo project, not a production gambling platform. Virtual coins have no cash value; there are no deposits, withdrawals or prizes. Do not reuse real passwords. The JSON file storage is suitable only for a small single-server demo; production deployment needs a proper database, HTTPS, stronger session/account protections, backups, rate limiting, audit logs, and operational monitoring. The multiplier/crash point is a simple random demo, not a provably-fair system. Do not expose this starter publicly with valuable accounts or funds.
