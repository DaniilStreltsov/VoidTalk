# VoidTalk

A messenger with end-to-end encryption, built as a Progressive Web App on Firebase with a small C++ backend.

VoidTalk supports direct chats and groups, voice messages, files, voice and video calls, and stories. The interface is Telegram-style and works on desktop and mobile, in light and dark themes, in English and Russian. Message text, attachments and previews are encrypted in the browser, so the server stores only ciphertext.

Try this app at: https://voidtalk-75df8.web.app/

## Features

- **Chats:** direct messages and groups, with replies, forwarding, editing, pinning, starred messages, search and multi-select.
- **Media:** photos, files and voice messages (with waveforms), all encrypted before upload.
- **Calls:** one-to-one and group voice and video calls (up to 8 people), built on WebRTC with no third-party call service:
  - End-to-end encrypted. The call setup is sealed with the same keys as messages, and each one-to-one call shows a 4-emoji key both people can compare.
  - Telegram-style screens: picture-in-picture video, speaking indicators, screen sharing on desktop, and a *Join* bar for group calls.
  - Media goes device to device, or through VoidTalk's own C++ TURN relay when networks block a direct path.
- **End-to-end encryption:**
  - Keys are kept in a vault sealed with your passphrase, so you can use several devices.
  - DM keys are signed and rotate every 30 days.
  - Each message gets its own key.
  - Groups use their own key, which is rotated when a member leaves.
  - Each chat has a safety number you can compare to verify the other person.
- **Profiles:** display name, @username, bio, avatar and online status.
- **Admin panel:** user management, bans, stories, maintenance mode and usage stats, all protected by the security rules.
- **PWA:** installable, with an offline app shell.
- **Ready for native shells:** a small platform bridge (`src/lib/platform.ts`) lets a desktop (WebView2/WKWebView) or Android WebView app add native notifications, push, an incoming-call screen and speaker routing without changing the web app.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (React PWA)"]
    UI["UI"] --> E2E["E2E crypto<br/>(Web Crypto)"]
  end

  subgraph Firebase
    HOST["Hosting"]
    AUTH["Auth"]
    FS[("Firestore")]
    ST[("Storage")]
    FCM["Cloud Messaging"]
  end

  subgraph Cloud Run["Cloud Run (C++)"]
    API["voidtalk-api"]
    EVT["voidtalk-events"]
  end

  subgraph VM["Compute Engine VM (C++)"]
    TURN["voidtalk-turn<br/>(STUN/TURN relay)"]
  end

  UI --> HOST
  UI <--> AUTH
  UI <--> FS
  UI <--> ST
  HOST -- "/api/**" --> API
  FS -- "Eventarc" --> EVT
  EVT --> FCM --> UI
  UI <-. "E2E-encrypted call signalling" .-> FS
  UI <== "WebRTC media (P2P, or relayed)" ==> TURN
```

| Concern | Where it runs | Why there |
|---|---|---|
| UI, encryption and key management | Browser | Private keys and plaintext never leave the device |
| Data and real-time sync | Cloud Firestore | Live listeners, offline cache |
| Files (attachments, voice, avatars) | Cloud Storage for Firebase | Stores the encrypted file data |
| Access control | Firestore and Storage security rules | Google enforces them on every request |
| Relay credentials for calls | C++ `voidtalk-api` on Cloud Run | Short-lived HMAC credentials, signed with a secret the browser never sees |
| Call push notifications, audio transcoding, stats | C++ `voidtalk-events`, triggered by Eventarc | Needs privileged access and ffmpeg |
| Voice and video media | Browser WebRTC, device to device; C++ `voidtalk-turn` when needed | Only the participants can decrypt it; Cloud Run can't receive UDP, so the relay runs on a small VM |

**Frontend:** React 19, Vite 7, Tailwind CSS v4, Radix/shadcn UI and the Firebase JS SDK.

**Backend:**
- C++20 with libcurl and OpenSSL; no Firebase Admin SDK.
- The API and event handlers verify Firebase ID tokens, issue TURN credentials, decode Eventarc protobuf events and send FCM pushes. Both services run from the same container image.
- `voidtalk-turn` is a STUN/TURN relay (RFC 8656) over UDP and TCP. It refuses to relay to private or internal addresses, and only ever sees encrypted packets.

**Encryption:**
- Call media: DTLS-SRTP. The DTLS fingerprints travel inside end-to-end encrypted signalling, so the server can't step into the middle.
- Key agreement: ECDH P-256.
- Signatures: ECDSA.
- Key derivation: HKDF-SHA-256.
- Encryption: AES-256-GCM with associated data.
- Passphrase: PBKDF2-SHA-256 with 600,000 iterations.

[ARCHITECTURE.md](ARCHITECTURE.md) goes into detail on every module, the encryption design and its limits, the data model, the security rules and the main flows.

## Repository layout

```
src/                 React app
  components/        screens and UI (messenger, chat-*, info-panel, AdminPanel, ...)
  contexts/          Auth, Crypto (E2E keys), Call, Theme, Language
  lib/               e2e.ts (encryption), calls/ (WebRTC engine + signalling), platform.ts, ...
public/              PWA assets and the messaging service worker
backend/             C++ Cloud Run service (CMake, Dockerfile, deploy.sh)
  turn/              C++ STUN/TURN relay (Dockerfile, deploy-turn.sh)
firestore.rules      Firestore security rules
storage.rules        Storage security rules
firebase.json        Hosting config (rewrites /api/** to Cloud Run)
```

## Getting started

### Prerequisites

- Node.js 20 or later
- The Firebase CLI (`npm i -g firebase-tools`)
- A Firebase project with Authentication, Firestore, Storage and Cloud Messaging enabled
- For the backend and the call relay: the Google Cloud SDK (`gcloud`) and a billing-enabled project

### Run the frontend locally

```bash
npm install
cp .env.example .env              # fill in your Firebase web app config
cp .firebaserc.example .firebaserc  # set your Firebase project id
npm run dev
```

The dev server runs at http://localhost:5173 and forwards `/api` to the backend at `localhost:8080`.

### Deploy

```bash
# Backend: Cloud Run services, Secret Manager, TTL policies and Eventarc triggers
# (Git Bash, WSL, macOS or Linux)
cd backend && ./deploy.sh

# Call relay: builds the TURN server and runs it on an e2-micro VM, then redeploy
# the API so it hands out the relay's address
./turn/deploy-turn.sh && SKIP_SETUP=1 ./deploy.sh
cd ..

# Web app and security rules
npm run build
firebase deploy --only hosting,firestore:rules,storage
```

The first `deploy.sh` run enables the required APIs, creates the backend service account and a random TURN secret in Secret Manager, sets up auto-deletion (TTL) of call documents, deploys `voidtalk-api` (public, reached through the Hosting rewrite) and `voidtalk-events` (private, invoked only by Eventarc), and creates the Firestore triggers. Later code-only updates: `SKIP_SETUP=1 ./deploy.sh`. The `region` in `firebase.json` must match the region you deployed to.

Without the relay, calls fall back to a public STUN server: they connect on most networks, but not between two strict NATs (some mobile carriers, corporate Wi-Fi). The relay VM costs about US$7 a month, plus network traffic for the calls that need it.

Check that it works:

```bash
curl https://<your-project-id>.web.app/api/health          # {"status":"ok",...}
gcloud run services logs read voidtalk-events --region europe-west1 --limit 50
```

### Run the backend locally

```bash
cd backend
docker build -t voidtalk-backend .
docker run --rm -p 8080:8080 \
  -e SERVICE_ROLE=all \
  -e GOOGLE_CLOUD_PROJECT=<your-project-id> \
  -e GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)" \
  voidtalk-backend
curl localhost:8080/api/health
```

With the container running, `npm run dev` forwards `/api` to it. Your own access token talks to the **real** project, so use a test account.

The relay can run locally too. Use your PC's LAN IP rather than `127.0.0.1`, because browsers don't send UDP to loopback from a LAN socket:

```bash
docker build -f turn/Dockerfile -t voidtalk-turn .
docker run --rm -p 3478:3478/udp -p 3478:3478/tcp -p 49152-49171:49152-49171/udp \
  -e EXTERNAL_IP=<your LAN IP> -e TURN_SECRET=<any 16+ chars> \
  -e RELAY_MIN_PORT=49152 -e RELAY_MAX_PORT=49171 voidtalk-turn
# and start the backend with -e TURN_SECRET=<same> -e "TURN_URLS=turn:<LAN IP>:3478?transport=udp,turn:<LAN IP>:3478?transport=tcp"
```

### Troubleshooting

| Symptom | Fix |
|---|---|
| `firebase deploy`: Cloud Run service not found | Run `backend/deploy.sh` first and check that `region` in `firebase.json` matches. |
| Trigger creation fails with a location error | `FIRESTORE_LOCATION` must be your Firestore database's location, not the Cloud Run region. |
| `403` from Firestore, Storage or FCM in the backend logs | The service account is missing a role: run `deploy.sh` again without `SKIP_SETUP`. |
| No push notification for calls | The user needs a non-empty `fcmToken` in `users/{uid}`, and `VITE_FIREBASE_VAPID_KEY` must be set. |
| Calls stay on "Connecting…" | The two networks block direct connections: deploy the relay (`turn/deploy-turn.sh`), then run `deploy.sh` again. Check that the VM's firewall rule `voidtalk-turn` exists. |
| "Hasn't set up secure encryption yet" when calling | Calls use the end-to-end keys: the other person must open VoidTalk once and set their passphrase. |

## Configuration and secrets

| Value | Where it lives | Secret? |
|---|---|---|
| `VITE_FIREBASE_*` (web config) | `.env` (git-ignored), bundled into the app | No: these are public identifiers. The security rules control access. |
| Firebase project id | `.firebaserc` (git-ignored) | No |
| TURN secret | Google Secret Manager (`turn-secret`, random), read by the API and the relay VM | **Yes**. It never appears in `.env`, a `VITE_` variable or VM metadata. |
| Backend credentials | Cloud Run service account (no key files) | — |

## Security notes

- The operator can still see some metadata: who talks to whom and when (calls included), profile names and photos, and group names. When the relay is used, it sees the two devices' IP addresses, but never the content. [ARCHITECTURE.md §4.8–4.9](ARCHITECTURE.md) lists all known limitations.
- If you find a vulnerability, please report it privately rather than in a public issue.
