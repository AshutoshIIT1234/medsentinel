# MedSentinel — medicine supply intelligence

Predicts medicine stockouts before they happen, finds stock that will expire unused, proposes transfers between facilities, and plans purchases — with the reasoning for every recommendation. Runs entirely on simulated data.

## Run it

```bash
npm install     # only needed for the "Ask the analyst" language-model feature
npm start       # http://localhost:3000
npm test        # engine and server tests
```

The dashboard has no build step and no front-end dependencies.

"Ask the analyst" calls Claude through the server. Sign in with `ant auth login`, or set `ANTHROPIC_API_KEY`, before `npm start`. Without credentials the rest of the app is unaffected and questions are answered by the built-in explainer instead.

## Deploy to Cloud Run

The repository has a `Dockerfile`; the server listens on `PORT`.

```bash
gcloud run deploy medsentinel --source . --region asia-south1 --allow-unauthenticated
```

To enable the language-model answers on Cloud Run, store an Anthropic API key in Secret Manager and add `--set-secrets ANTHROPIC_API_KEY=anthropic-api-key:latest`. Without it the deployed app still works and uses the built-in explainer.

## What it does

| Challenge feature | Where | How |
|---|---|---|
| Predictive stockout intelligence | Overview, Stockout forecast | Per facility–medicine demand forecast (day-of-week seasonality, exponentially smoothed level, damped trend), then a day-by-day depletion of batch stock. Gives the stockout date, the probability of running out before supply recovers, and a 14-day backtest error. |
| Medicine expiry intelligence | Expiry | Stock is consumed first-expiry-first-out against the forecast; whatever is left in a batch on its expiry date is "expiring unused". Each batch gets an action: redistribute, dispense first, pause ordering, or return/dispose. |
| Smart resource redistribution | Redistribution | Matches predicted shortages with surplus elsewhere. Units that would expire are offered first. Every proposal is checked for donor safety cover, arrival before stockout, usable shelf life on arrival, cold-chain range, and transport cost against stock value. |
| Intelligent procurement planning | Procurement | Reorder point = forecast demand over the lead time + safety stock. Order quantity covers lead time + 30 days, net of usable stock and inbound supply, rounded to whole packs. Flags orders that cannot arrive before stock runs out. CSV export. |
| AI decision intelligence | Every detail panel, AI analyst | Each finding states why it arises, who is affected and which action reduces the risk. The analyst tab gives a ranked situation brief and answers free-text questions from the live analysis. |

Approving a transfer moves the stock in the plan (as an in-transit shipment) and recalculates everything: the recipient's forecast, the donor's expiry risk, and the purchase plan. Rejecting one stops it being proposed again. The two what-if sliders (demand surge, supplier delay) rerun the whole analysis.

## The simulated network

Six facilities and twelve essential medicines, with 120 days of daily consumption, batch-level stock with expiry dates, and open purchase orders. Data is generated from a fixed seed relative to today's date, so the demo is the same on every load. A few situations are placed deliberately so the textbook cases are always present:

- **Hilltop / amoxicillin** runs out in 4 days while **Riverside** holds five months of it with a batch about to expire (the example in the brief).
- **Northgate / insulin** is short and can only be supplied from a facility with cold storage within cold-box range.
- **Southbank / oxytocin** is short and nobody has surplus, so procurement is the only lever.
- **Northgate / paracetamol** has a large batch expiring in 12 days: too late to move.

## Layout

```
public/js/data.js     simulated facilities, medicines, consumption, batches, purchase orders
public/js/engine.js   forecasting, stock projection, risk, transfers, expiry, procurement, explanations
public/js/charts.js   SVG line chart with hover tooltip
public/js/app.js      UI
server.mjs            static server + POST /api/ask (Claude)
test/                 engine and server tests
Dockerfile            container image for Cloud Run
```

`engine.js` is plain JavaScript with no DOM access, so the same file runs in the browser, the tests, and Node.

## Engineering notes

- **Security.** Strict Content-Security-Policy (own scripts only, no inline script), `nosniff`, frame denial and no-referrer on every response. Static paths are confined to `public/`. `/api/ask` requires JSON, caps body size and question length, is rate limited per client, and never returns upstream error details. All dynamic text is HTML-escaped before rendering. The API key stays on the server; the container runs as a non-root user.
- **Testing.** `npm test` runs 25 tests with Node's built-in runner: forecasting, FEFO projection, transfer constraints, approvals, procurement, scenarios, and the HTTP server (headers, path traversal, input validation, rate limiting, caching). CI runs them on every push.
- **Accessibility.** Keyboard-operable tabs (arrow keys, Home/End), skip link, visible focus, focus restored after every re-render, live-region announcements for approvals and scenario changes, table headers with scope, risk shown by icon and label as well as colour, a data table behind every chart, light and dark themes, reduced-motion support.
- **Efficiency.** No framework or build step; about 85 KB of first-party JavaScript before compression. The full analysis of 68 positions over a 120-day horizon takes about 40 ms. Static files are hashed and gzipped once, then served with ETag revalidation.

## Assumptions worth knowing

- Service level 95% (z = 1.65) for safety stock; donors keep at least 45 days of cover.
- A transferred batch needs 14 days of shelf life on arrival, and the recipient must be forecast to use it before it expires.
- Transit is one handling day plus one day per 120 km; cold-chain transfers are limited to 120 km.
- Transport cost is a flat fee plus a per-km rate (50% more for cold chain). A transfer worth less than its transport is only proposed for vital medicines, and is flagged.
- Proposals are decision support. Nothing is ordered or shipped; approval is recorded in the browser only.
