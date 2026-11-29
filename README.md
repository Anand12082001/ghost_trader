# Ghost Trader — Groww Trading API Console

Full-stack web application (**Node.js + Express** backend + **React + Vite + Tailwind CSS** frontend) for authenticating with the Groww Trading API (`https://api.groww.in/v1`) and viewing account profile, margins, Demat holdings, CASH/F&O positions, orders, live quotes, 5-level market depth, and historical candlestick charts.

## Quick Start

1. **Install dependencies** (already installed if bootstrapped):
   ```bash
   npm run install:all
   ```
2. **Configure credentials** in `server/.env` (copy from `server/.env.example`) or enter them directly in the web UI:
   - **TOTP Token Flow (`role: "auth-totp"`)**: Supply your `TOTP Token` JWT (`GROWW_API_KEY`) and your **Base32 TOTP Secret** (`GROWW_API_SECRET`) — or enter a live 6-digit authenticator code directly in the UI.
   - **API Key & Secret Approval Flow**: Supply `GROWW_API_KEY` + `GROWW_API_SECRET` (computes `SHA-256(secret + timestamp)`).
   - **Direct Access Token Flow**: Supply a daily Groww Bearer `GROWW_ACCESS_TOKEN`.
3. **Run development servers** (Express on `http://localhost:5000`, React + Tailwind on `http://localhost:5173`):
   ```bash
   npm run dev
   ```
4. **Run unit/API tests & production build**:
   ```bash
   npm test
   npm run build
   npm start
   ```

## Note About Your Shared Credential

The JWT pasted for both `API KEY` and `API SECRET` in the initial prompt decodes with `"role": "auth-totp"` and `"vendorName": "growwApi"`. Groww requires `auth-totp` tokens to be exchanged at `POST /v1/token/api/access` with a 6-digit TOTP generated from your **Base32 TOTP Secret** (shown once when creating the TOTP token on Groww Cloud) — not a second copy of the JWT. You can paste your Base32 TOTP Secret, a 6-digit TOTP code from your authenticator app, or a daily Access Token in the **API Credentials** panel, or click **Load Sample Data Preview** to inspect the formatted UI immediately.

