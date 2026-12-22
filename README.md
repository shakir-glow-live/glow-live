# Glow Live (standalone)

Live-streaming social app. Owner/admin: **Shakir** (`Shakir_live`). Host keeps **60%**, owner **40%**.
**100 coins = 2.85 SAR** (packs: 100=2.85, 550=15.68, 1,200=34.20, 6,500=185.25, 14,000=399, 30,000=855 SAR).
Gifts: Rose 5, Heart 10, Kiss 15, Perfume 50, Diamond 100, Ring 300, Car 500, Lion 1,000, Rocket 5,000,
Castle 10,000, Yacht 20,000, Crown 50,000 coins. Host can withdraw from one 100-coin gift
(60 diamonds = 1.71 SAR) via EasyPaisa / JazzCash / bank / PayPal / Wise, admin-approved.

> **TEST MODE:** No real payment gateway is connected. Coin "purchases" and withdrawals are
> recorded in-app for admin approval only. No real money is taken or paid. Do not promise
> hosts real earnings until a payment company + payout account are connected.

Features: signup (male/female, date of birth 18+, mobile, email), login with username or email,
Google/Facebook sign-in (OAuth, env keys below; new social accounts complete gender/date of
birth 18+/mobile before going live), co-host live (two hosts share one split screen, no timer,
no score, unlimited times; can start a 5-minute PK from co-host), PK battle (5 minutes,
unlimited times), public/premium live with coin
entry, live chat/likes/gifts, beauty filters with strength slider, 3-message rule (chat opens
unlimited only if host replies), 1-to-1 WebRTC video call only after gifts reach the host's own
coin target, watermark + privacy shield on live/call, wallet/convert/withdraw, admin dashboard
(users, bans, withdrawals, reports, owner 40% revenue).

Honest limits:
- Host camera is a local preview with filters; viewers see the live stage/chat/gifts.
  Real broadcast video to many viewers needs a WebRTC media server (e.g. LiveKit) — not included.
- 1-to-1 video call uses WebRTC with a public STUN server; some mobile networks need a TURN
  server, so calls may fail on strict NAT.
- Screenshot/screen-recording cannot be fully blocked in a web app (watermark + black shield only).

## Run locally
```
ADMIN_PASSWORD=choose-a-strong-password npm start   # http://localhost:3000
node test.js                                        # smoke tests
```
Admin login: username `Shakir_live`, password = the `ADMIN_PASSWORD` environment variable.
Never put the password in code, git, or chat.

## Deploy free on Render (professional link, no muse.ai, no card)
Render free web service: 512 MB RAM, sleeps after 15 min idle (~1 min to wake),
750 free instance-hours/month, 5 GB bandwidth. No credit card for the free plan.

1. Put this folder in a Git repo (GitHub/GitLab/Bitbucket). Render deploys from a git repo —
   there is no zip-upload deploy. A free GitHub account + a private repo named `glow-live` works.
2. In the Render dashboard (Shakir's workspace): **New → Blueprint**, connect the repo.
   `render.yaml` creates the free web service named `glow-live`.
   Link will be `https://glow-live.onrender.com` if that name is free, otherwise
   `https://glow-live-xxxx.onrender.com` (Render adds a suffix). No muse.ai in the link.
   (Manual alternative: New → Web Service → connect repo → Runtime Node,
   Build `npm install`, Start `npm start`, Instance type **Free**.)
3. Set environment variables in Render dashboard → service → Environment:
   - `ADMIN_PASSWORD` = a strong password Shakir chooses himself in the dashboard.
   - Optional Google sign-in: create an OAuth web client in Google Cloud Console with
     authorized redirect URI `https://glow-live.onrender.com/auth/google/callback`, then set
     `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in Render.
   - Optional Facebook sign-in: create a Meta app with Facebook Login, valid OAuth redirect URI
     `https://glow-live.onrender.com/auth/facebook/callback`, then set `FACEBOOK_APP_ID` and
     `FACEBOOK_APP_SECRET` in Render. Facebook may require app review before public users can
     log in. Without these keys the buttons show a "being set up" message; email login works.
   - `DATABASE_URL` = free Postgres connection string (see below). Recommended.
4. Deploy. First open may take ~1 minute while the free service wakes.

### Data persistence — important
All users share this one backend/admin (unlike the Muse share-link copy).
But Render free filesystem is **ephemeral**: the JSON data file is lost on spin-down/redeploy.
For data that survives, set `DATABASE_URL` to a free Postgres:
- Render free Postgres: 1 GB, but **expires 30 days** after creation.
- Neon or Supabase free Postgres: longer-lived free tiers, need their own free signup.
The app auto-creates its table on first start. Without `DATABASE_URL` it still runs,
but accounts/coins can disappear when the free service restarts — test only.

### Later, when earning starts
Custom domain (e.g. glowlive.app — domain costs money), paid always-on hosting,
real payment gateway + business/payout account, native Android/iOS app
(only native can fully block screenshots), WebRTC media server for real broadcast.
