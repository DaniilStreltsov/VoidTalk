# VoidTalk

A messenger with end-to-end encryption, built as a Progressive Web App on Firebase with a small C++ backend.

VoidTalk supports direct chats and groups, voice messages, files, voice and video calls, and stories. The interface is Telegram-style and works on desktop and mobile, in light and dark themes, in English and Russian. Message text, attachments and previews are encrypted in the browser, so the server stores only ciphertext.

Try this app at: https://voidtalk-75df8.web.app/

## Features

- **Chats:** direct messages and groups, with replies, forwarding, editing, pinning, starred messages, search and multi-select.
- **Media:** photos, files and voice messages (with waveforms), all encrypted before upload.
- **Calls:** one-to-one and group voice and video calls through ZEGOCLOUD, with push notifications for incoming calls.
- **End-to-end encryption:**
  - Keys are kept in a vault sealed with your passphrase, so you can use several devices.
  - DM keys are signed and rotate every 30 days.
  - Each message gets its own key.
  - Groups use their own key, which is rotated when a member leaves.
  - Each chat has a safety number you can compare to verify the other person.
- **Profiles:** display name, @username, bio, avatar and online status.
- **Admin panel:** user management, bans, stories, maintenance mode and usage stats, all protected by the security rules.
- **PWA:** installable, with an offline app shell.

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

  UI --> HOST
  UI <--> AUTH
  UI <--> FS
  UI <--> ST
  HOST -- "/api/**" --> API
  FS -- "Eventarc" --> EVT
  EVT --> FCM --> UI
  UI <--> ZEGO["ZEGOCLOUD<br/>(call media)"]
```

| Concern | Where it runs | Why there |
|---|---|---|
| UI, encryption and key management | Browser | Private keys and plaintext never leave the device |
| Data and real-time sync | Cloud Firestore | Live listeners, offline cache |
| Files (attachments, voice, avatars) | Cloud Storage for Firebase | Stores the encrypted file data |
| Access control | Firestore and Storage security rules | Google enforces them on every request |
| Signing call tokens | C++ `voidtalk-api` on Cloud Run | Needs the ZEGOCLOUD secret, which can't be shipped to the browser |
| Call push notifications, audio transcoding, stats | C++ `voidtalk-events`, triggered by Eventarc | Needs privileged access and ffmpeg |
| Voice and video media | ZEGOCLOUD | WebRTC relay |

**Frontend:** React 19, Vite 7, Tailwind CSS v4, Radix/shadcn UI and the Firebase JS SDK.

**Backend:**
- C++20 with libcurl and OpenSSL; no Firebase Admin SDK.
- Verifies Firebase ID tokens, signs ZEGOCLOUD Token04, decodes Eventarc protobuf events and sends FCM pushes.
- Both services run from the same container image.

**Encryption:**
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
  lib/               e2e.ts (encryption), encryptedFiles.ts, notifications, ...
public/              PWA assets and the messaging service worker
backend/             C++ Cloud Run service (CMake, Dockerfile, deploy.sh)
firestore.rules      Firestore security rules
storage.rules        Storage security rules
firebase.json        Hosting config (rewrites /api/** to Cloud Run)
```

## Getting started

### Prerequisites

- Node.js 20 or later
- The Firebase CLI (`npm i -g firebase-tools`)
- A Firebase project with Authentication, Firestore, Storage and Cloud Messaging enabled
- For calls: a [ZEGOCLOUD](https://www.zegocloud.com/) project and the Google Cloud SDK (`gcloud`)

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
# Backend: Cloud Run services, Secret Manager and Eventarc triggers
# (Git Bash, WSL, macOS or Linux). The first run asks for the ZEGOCLOUD ServerSecret.
cd backend && ZEGO_APP_ID=<your-app-id> ./deploy.sh

# Web app and security rules
npm run build
firebase deploy --only hosting,firestore:rules,storage
```

The first `deploy.sh` run enables the required APIs, creates the backend service account, stores the ZEGOCLOUD secret in Secret Manager, deploys `voidtalk-api` (public, reached through the Hosting rewrite) and `voidtalk-events` (private, invoked only by Eventarc), and creates the Firestore triggers. Later code-only updates: `SKIP_SETUP=1 ./deploy.sh`. The `region` in `firebase.json` must match the region you deployed to.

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
  -e ZEGO_APP_ID=<AppID> -e ZEGO_SERVER_SECRET=<ServerSecret> \
  voidtalk-backend
curl localhost:8080/api/health
```

With the container running, `npm run dev` forwards `/api` to it, so calls work in development. Your own access token talks to the **real** project, so use a test account.

### Troubleshooting

| Symptom | Fix |
|---|---|
| `firebase deploy`: Cloud Run service not found | Run `backend/deploy.sh` first and check that `region` in `firebase.json` matches. |
| Trigger creation fails with a location error | `FIRESTORE_LOCATION` must be your Firestore database's location, not the Cloud Run region. |
| `403` from Firestore, Storage or FCM in the backend logs | The service account is missing a role: run `deploy.sh` again without `SKIP_SETUP`. |
| No push notification for calls | The user needs a non-empty `fcmToken` in `users/{uid}`, and `VITE_FIREBASE_VAPID_KEY` must be set. |

## Configuration and secrets

| Value | Where it lives | Secret? |
|---|---|---|
| `VITE_FIREBASE_*` (web config) | `.env` (git-ignored), bundled into the app | No: these are public identifiers. The security rules control access. |
| Firebase project id | `.firebaserc` (git-ignored) | No |
| ZEGOCLOUD ServerSecret | Google Secret Manager, read only by the backend | **Yes**. Never put it in `.env` or a `VITE_` variable. |
| Backend credentials | Cloud Run service account (no key files) | — |

## Security notes

- The operator can still see some metadata: who talks to whom and when, profile names and photos, and group names. Calls are protected by transport encryption only, not end to end. [ARCHITECTURE.md §4.8–4.9](ARCHITECTURE.md) lists all known limitations.
- If you find a vulnerability, please report it privately rather than in a public issue.
