# Multi-Chain Telegram Scanner & Trader

Scan and trade tokens across Solana, Ethereum, Base, BNB, and Robinhood Chain from Telegram.

## Setup

```bash
cd multi-chain-tg-bot
npm install
cp .env.example .env
# Edit .env — add TELEGRAM_BOT_TOKEN and (optional) ONEINCH_API_KEY
npm start
```

Get a free 1inch API key at https://portal.1inch.dev for EVM swaps.

## Commands

- `/start` — Welcome + help (with Wallet generate / import buttons)
- `/scan <chain>` — Recent tokens (solana, ethereum, base, bsc, robinhood)
- `/token <ca> [chain]` — Full token info
- `/quote <CA> <amount> [chain]` — Get swap quote (native → token)
- `/buy <CA> <amount> [chain]` — Execute buy (native → token). Auto-tracks position.
- `/sell <CA> <percent|amount> [chain]` — Sell token → native (e.g. `50%` or raw amount)
- `/positions` — List open tracked positions with rough PnL
- `/wallet` — Show current wallet (addresses, balances, keys, seed)
- `/generate` — Generate a new unified wallet (one seed for Solana + EVM)
- `/import <seed_or_key>` — Import 12-word seed or private key

## Notes

- Positions are stored in memory (cleared on restart).
- Fund the generated address before trading.
- For production, use encrypted storage for keys and a database for positions.
