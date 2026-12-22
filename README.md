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

## Master-prompt features (2026-12-22)
Phone-number + password login; mobile OTP in honest TEST MODE (no SMS provider —
code shown on screen, no SMS sent, until an SMS service is connected); email and
Google/Facebook login (OAuth keys required); stay logged in (1-year sliding session).
Feed: For You / Following / LIVE / Trending / Saved, autoplay muted videos
(IntersectionObserver), like/comment/share/save/gift, clickable #hashtags,
original built-in sound tones (WebAudio, no copyrighted music), gallery upload,
in-app camera recording (MediaRecorder), trim start/end + filter + resolution
saved with the post. LIVE: moderators (delete chat/mute/kick), guests up to 4,
live ranking + top-live leaderboard, follower live notifications, replay
(host-recorded video up to ~8 MB + always-saved summary). Chat: text/image/voice,
online status, notifications (message/follow/live/gift/admin) with unread counts.
Website pages in-app: About, Download, Terms, Privacy, Community Guidelines,
Contact, Creator registration, Business partnership (forms go to admin support).
Admin: stats (total/active/online users, videos, live), live monitoring, post
moderation hide/delete, reports incl. copyright, gift prices + commission settings
(default host 60% / owner 40%), broadcast in-app notification (real push needs
FCM/APNs keys), support replies, ban/suspend/flag-fake, moderator/creator roles.
Security: scrypt-hashed passwords, rate-limit anti-spam, 18+ signup, reporting,
block/unblock, privacy controls. Payments remain TEST MODE.

## API (selected)
Auth: POST /api/signup, /api/login (username/email/mobile), /api/auth/otp/request,
/api/auth/otp/verify (test mode), /api/auth/remember, /api/logout, GET /api/auth/providers.
Feed/posts: GET /api/feed?following=1|tab=trending|hashtag=x|saved=1|userId=n,
POST /api/post/create|like|comment|save|delete, GET /api/post, /api/sounds, /api/search.
Live: POST /api/stream/start|end|mode|unlock|moderator|mod-action|guest/invite|
guest/respond|guest/leave|replay, GET /api/stream, /api/stream/ranking, /api/replays,
PK /api/pk/*, co-host /api/cohost/*, POST /api/comment|like|gift|points.
Social: POST /api/follow|block|report|message (text/image/voice), GET /api/messages,
/api/conversations, /api/notifications, POST /api/notifications/read, /api/support.
Money (test): POST /api/recharge|convert|withdraw, GET /api/wallet.
Admin (owner/moderator): GET /api/admin, POST /api/admin/withdraw|ban|coins|post|
report|settings|broadcast|support|role.

## Database structure
Single JSON state document: Postgres table `glow_state(id int PK, data jsonb)`
when DATABASE_URL is set, else local data.json fallback. Collections: users
(hashed password, sessions, settings, savedPostIds, role), streams (moderators,
guests, muted, kicked, gifters), comments, messages, posts (hashtags, soundId,
trim, filter, resolution, hidden), follows/followRequests/blocks, calls, pks,
cohosts, notifications, supportTickets, replays, transactions, withdrawals,
reports, giftTotals, adminSettings, ownerRevenueSar. Media is stored as data
URLs inside the state (size-capped) — for scale, move media to object storage/CDN
and split collections into tables.

## Scale limits (honest)
This Node app is one instance with polling; it is not yet millions-of-users scale.
For that: Postgres tables + indexes, Redis, WebSocket realtime, WebRTC media
server (LiveKit) + TURN, object storage + CDN for video, native React Native/
Flutter apps, FCM/APNs push, SMS provider, and a real payment gateway — most
need paid services/keys/business accounts. Android APK (WebView) + iPhone PWA
install exist today; Play Store/App Store need developer accounts.
