# VoidTalk — Architecture

This document describes how VoidTalk is built: what runs where, what each module
does, how data moves through the system, and how the end-to-end encryption works
(including what it does **not** protect against).

It reflects the code as of December 2026.

---

## Contents

1. [Overview](#1-overview)
2. [Deployment topology](#2-deployment-topology)
3. [Frontend (React web app)](#3-frontend-react-web-app)
4. [End-to-end encryption](#4-end-to-end-encryption)
5. [Backend (C++ on Cloud Run)](#5-backend-c-on-cloud-run)
6. [Data model (Firestore & Storage)](#6-data-model-firestore--storage)
7. [Security rules](#7-security-rules)
8. [Key flows, step by step](#8-key-flows-step-by-step)
9. [Configuration, secrets and deployment](#9-configuration-secrets-and-deployment)
10. [Known limitations and suggested next steps](#10-known-limitations-and-suggested-next-steps)
11. [Repository layout](#11-repository-layout)

---

## 1. Overview

VoidTalk is a messenger (direct chats, groups, voice messages, files, voice/video
calls, admin-published stories) built as a **Progressive Web App** on top of
**Firebase**, with a small **C++ backend** for the few things a browser must not
or cannot do.

The guiding split is:

| Concern | Where it runs | Why there |
|---|---|---|
| UI, message encryption/decryption, key management | Browser | Private keys and plaintext must never reach a server |
| Data storage & real-time sync | Firestore | Live listeners, offline cache, security rules |
| Files (attachments, voice, avatars, story media) | Cloud Storage for Firebase | Large binary objects, rule-protected |
| Access control | Firestore / Storage security rules | Enforced by Google on every client request |
| Short-lived relay (TURN) credentials for calls | C++ backend, `voidtalk-api` | Signed with a secret that can't be shipped to browsers |
| Reacting to new data (push for calls, audio transcoding, stats) | C++ backend, `voidtalk-events` | Needs privileged access and ffmpeg |
| Voice/video media | Browser WebRTC, device to device; C++ `voidtalk-turn` relay when no direct path exists | End-to-end encrypted (DTLS-SRTP keyed through authenticated, encrypted signalling) |

```mermaid
flowchart LR
  subgraph Browser["Browser / installed PWA"]
    UI["React UI"]
    E2E["CryptoContext + lib/e2e<br/>(Web Crypto API)"]
    IDB[("IndexedDB<br/>device vault key")]
    RTC["lib/calls<br/>(WebRTC mesh)"]
    SW["Service worker<br/>(PWA + FCM)"]
  end

  subgraph Firebase
    HOST["Firebase Hosting"]
    AUTH["Firebase Auth"]
    FS[("Firestore<br/>eur3")]
    ST[("Cloud Storage<br/>europe-central2")]
    FCM["Cloud Messaging"]
  end

  subgraph GCP["Google Cloud (europe-west1)"]
    API["Cloud Run: voidtalk-api"]
    EVT["Cloud Run: voidtalk-events"]
    EA["Eventarc triggers"]
    SM["Secret Manager"]
  end

  subgraph VM["Compute Engine VM"]
    TURN["voidtalk-turn<br/>(C++ STUN/TURN)"]
  end

  UI --> HOST
  UI <--> AUTH
  UI <--> FS
  UI <--> ST
  UI --> E2E --> IDB
  HOST -- "/api/**" --> API
  API --> SM
  API --> FS
  FS -- "document created" --> EA --> EVT
  EVT --> FS
  EVT --> ST
  EVT --> FCM --> SW
  RTC <-. "encrypted signalling" .-> FS
  RTC <== "DTLS-SRTP media (P2P or relayed)" ==> TURN
  API -. "TURN credentials" .-> RTC
```

---

## 2. Deployment topology

| Component | Product | Region | Notes |
|---|---|---|---|
| Static web app | Firebase Hosting (`<your-project-id>.web.app`) | global CDN | Serves `dist/` (Vite build) |
| API | Cloud Run service `voidtalk-api` | `europe-west1` | Public; reached via Hosting rewrite `/api/** → voidtalk-api` |
| Event handlers | Cloud Run service `voidtalk-events` | `europe-west1` | Private (`--no-allow-unauthenticated`), only Eventarc may invoke |
| Database | Cloud Firestore `(default)` | `eur3` (multi-region Europe) | |
| Files | Cloud Storage for Firebase | `europe-central2` | |
| Auth | Firebase Authentication | global | Email/password, Google, phone (SMS) |
| Push | Firebase Cloud Messaging | global | Used for incoming-call notifications |
| Call relay | Compute Engine VM `voidtalk-turn` (e2-micro, Container-Optimized OS) | `europe-west1-b` | Own C++ STUN/TURN server; UDP+TCP 3478, relay ports 49152–49451/udp |
| Secrets | Secret Manager | automatic | `turn-secret` (shared by the API and the relay) |

Because the API sits behind the Hosting rewrite, the browser calls it on the
**same origin** (`/api/ice-servers`) — no CORS, and no backend URL in the frontend.

Both Cloud Run services run **the same container image**; the `SERVICE_ROLE`
environment variable (`api`, `events`, or `all` for local testing) decides which
routes the binary registers.

---

## 3. Frontend (React web app)

**Stack:** React 19, Vite 7, Tailwind CSS v4, Radix/shadcn UI components,
lucide-react icons, react-hot-toast, `vite-plugin-pwa` (installable, offline
shell), Firebase JS SDK v10+. Calls use the browser's own WebRTC (no call SDK).

### 3.1 Entry and app shell

| File | Responsibility |
|---|---|
| `src/main.jsx` | Mounts React. |
| `src/App.jsx` | Provider tree: `ErrorBoundary → ThemeProvider → LanguageProvider → AuthProvider`; signed in: `CryptoProvider → CallProvider → Messenger + CallScreen` (calls are negotiated with the end-to-end keys). Routes: `/admin` → `AdminPanel`, otherwise `Auth` (signed out) or `Messenger` (signed in). Shows a *suspended* screen when the user's profile has `status: 'banned'` (live listener) and a *maintenance* screen when `system/config.maintenanceMode` is on. `CallScreen` sits next to the messenger, so calls ring on every screen. |
| `src/firebase.js` | Initialises the Firebase app from `VITE_FIREBASE_*` env vars; exports `auth`, `db`, `storage`, `messaging`. These values are public identifiers, not secrets — access is controlled by the security rules. |

### 3.2 Contexts (global state)

**`AuthContext.jsx`**
- Wraps Firebase Auth: `signup` (email), `login`, `loginWithGoogle` (popup),
  `setupRecaptcha` + `loginWithPhone` (SMS), `logout`, `refreshUser`.
- **Sign-up order matters:** the account is created *first*, then the username
  uniqueness check runs (the `users` collection is readable only when signed in),
  then the profile is written. If the name is taken or registration is closed, the
  new auth account is deleted again so no half-created accounts remain.
- `saveUserToFirestore` creates `users/{uid}` (`uid, email, phone, username,
  displayName, fcmToken, createdAt`). It also repairs profiles that were left
  without a username by older app versions.
- **Live profile:** subscribes to `users/{uid}` and merges it into `currentUser`.
  Changes to `lastSeen`/`fcmToken` alone are ignored so presence writes don't
  re-render the app.
- **Presence:** on mouse/keyboard/touch/visibility activity, writes
  `users/{uid}.lastSeen` (ISO time) at most once a minute; stops after 5 minutes
  idle. Uses `updateDoc` (never creates the profile), and all listeners are torn
  down on every auth change.

**`CallContext.tsx`** — call lifecycle (see [§3.5](#35-calls-webrtc)): creating
`calls/{id}`, ringing (ringtone, native call UI, notification), answering, busy /
declined / missed / ended states, joining and leaving group calls, the ring timeout,
the call-history system message, and the state `CallScreen` renders (participants,
mic/camera/screen state, emoji key). Remote audio plays from `<audio>` elements
owned by the provider, so it keeps playing while the call UI is minimized.

**`CryptoContext.tsx`** — `CryptoProvider` wraps the messenger and exposes
`useE2E()`: the encryption vault (set up / unlock / reset / change passphrase), key
rotation, contact verification, group-key versions, and `seal` / `open` for every
ciphertext. Explained in [§4](#4-end-to-end-encryption). `logout()` in AuthContext
also deletes this device's keys.

**`ThemeProvider.tsx`** — `light` / `dark` / `system`; puts the class on `<html>`
and persists in `localStorage['vite-ui-theme']`. Shared by the messenger, login
page and admin panel.

**`LanguageContext.jsx`** — EN/RU string table and `t(key)`.

### 3.3 Main screens and components

| Component | What it does |
|---|---|
| `Auth.jsx` | Login / sign-up page: email+password, phone (SMS code), Google. Brand panel on desktop, single column on mobile. Maps Firebase error codes to plain messages. |
| `messenger.tsx` | The orchestrator. Subscribes to my chats (`participants array-contains me`), to every chat's messages, and to participants' profiles (live names/photos/presence). Decrypts messages and chat previews, sends (`sendToChat`), deletes, forwards, copies, mutes, clears, pins, starts chats/groups/calls, shows in-app notifications. |
| `chat-sidebar.tsx` | Chat list, search (chats, messages, global people search), hamburger drawer (profile, new group, new message, settings, night mode), multi-select of chats. |
| `chat-header.tsx` | Title, avatar, online/last-seen, call buttons, in-chat search, menu (encryption / security code, mute, clear, delete, block, report). Clicking the title opens the info panel. |
| `info-panel.tsx` | Telegram-style **User Info / Group Info** panel: a right-hand column on wide screens (≥1280 px), a slide-over on tablets and a full page on phones. Photo, status, quick actions (message, mute, call, video, search), bio, @username, encryption status, notifications; for groups the member list (admin menu: make/dismiss admin, remove), *Add members* sub-page, rename and photo change; shared **Media / Files / Voice / Links** tabs (files are decrypted only when opened); clear history, report, block, leave and delete. |
| `panel-ui.tsx` | Shared pieces for the side panels: top bar, card sections, icon rows, switch, action tiles. |
| `chat-messages.tsx` | Message list: bubbles, date separators, replies (jump to quoted message), forwards, files/voice playback, desktop context menu, touch menu, long-press/Ctrl-click selection, swipe-to-reply. |
| `chat-input.tsx` | Composer: text, emoji, attachments, voice recording (with waveform), reply/edit preview. |
| `message-selection.tsx` | Selection bar (copy/forward/delete) and the forward dialog. |
| `people-panels.tsx` | New chat (people search) and two-step *create group* flow (members → name/photo). |
| `ProfileSettings.tsx` | Settings, opened inside the left column: profile card, account (email, only shown to the owner; @username; bio), starred messages, night mode, language, encryption passphrase, log out. *Edit profile* sub-page changes the name, the bio (≤ 70 characters, public, stored as `users/{uid}.bio`; the rules allow at most 140) and the photo (`avatars/{uid}/…`). |
| `StoriesList.tsx` | Story rings and the viewer (full screen on phones, 9:16 card on desktop). Counts an anonymous `+1` view per device. |
| `CallScreen.tsx` | Telegram-style call UI: 1:1 (blurred avatar or full-screen video, picture-in-picture self view, emoji key, round controls) and group (tile grid with speaking rings, tap to enlarge), plus the "voice chat started" join card. |
| `AdminPanel.tsx` | `/admin`: dashboard (users, online, daily stats), users (search, ban/unban — contact details masked), stories CRUD, reports queue, settings (push, maintenance, registration), append-only activity log. Requires `role/type == 'admin'`; every action is also enforced by rules. |
| `ConfirmDialog.tsx`, `UserAvatar.tsx`, `PinBanner.tsx`, `chat-empty.tsx`, `ui/*` | Shared UI pieces. |

### 3.4 Hooks and libraries

| File | Purpose |
|---|---|
| `lib/e2e.ts` | E2E v3 primitives over Web Crypto: HKDF, AES-GCM sealing with associated data, ECDSA signatures, group-key wrapping, safety numbers, file encryption, device key store. See [§4](#4-end-to-end-encryption). |
| `lib/encryptedFiles.ts` | Encrypt-then-upload attachments; `useFileSrc()` downloads, decrypts and shows them from a `blob:` URL. |
| `lib/crypto.ts` | **Legacy (v1/v2), read-only:** decrypts messages from before v3. |
| `components/EncryptionGate.tsx`, `components/EncryptionInfo.tsx` | Passphrase screens; per-chat Encryption dialog (security code) and key-change banner. |
| `hooks/useUserSearch.ts` | Debounced people search (by username / display name); never returns email or phone; hides banned users. |
| `lib/calls/session.ts` | `CallSession`: the WebRTC mesh engine (no React/Firebase inside). |
| `lib/calls/signaling.ts` | End-to-end encrypted signalling over Firestore (`calls/{id}/peers`, `calls/{id}/signals`). |
| `lib/calls/iceServers.ts` | `POST /api/ice-servers` with the Firebase ID token; caches the STUN/TURN list for half its lifetime; falls back to public STUN without a backend. |
| `lib/platform.ts` | Platform layer for native WebView shells (see [§3.6](#36-platform-layer-desktop-and-android-shells)). |
| `lib/notifications.ts` | Asks for notification permission only from a user gesture; saves the FCM token. |
| `lib/chat-ui.ts` | Formatting helpers (avatar colours, initials, list times, "last seen", online check, message descriptions). |
| `public/firebase-messaging-sw.js` | FCM background handler: shows the incoming-call notification and focuses/opens the app on click. |

### 3.5 Calls (WebRTC)

Calls are VoidTalk's own: browser WebRTC for media, Firestore for signalling, and a
C++ relay for networks where devices can't reach each other. No third-party call
service is involved.

**Topology — mesh.** Every participant has one `RTCPeerConnection` to every other
participant (1:1 = one connection; a group of *n* = *n−1* per person). Media goes
device to device; when NATs or firewalls block that, it goes through the TURN relay,
which only forwards encrypted packets. Mesh keeps the server out of the media path
entirely, which is what makes the calls end-to-end encrypted, at the cost of upload
bandwidth: group calls are limited to **8 people**, and video in group calls is sent
at 640×360 / ≤ 600 kbit/s (1:1: 720p / ≤ 1.5 Mbit/s).

**Why it is end-to-end encrypted.** WebRTC always encrypts media with DTLS-SRTP;
the keys come from a DTLS handshake whose certificates are pinned by the
`a=fingerprint` lines in the SDP. Whoever can rewrite the SDP can put themselves in
the middle — normally that is the signalling server. Here every signalling message
(offer, answer, ICE candidates) is sealed exactly like a direct message: ECDH between
the two people's **signed** DM keys → HKDF → AES-256-GCM, with associated data
`call:<callId> | <signal doc id> | <sender uid> | signal`. So the server (and Google)
can neither read the SDP — it never sees anyone's IP addresses — nor change the
fingerprints, and a group member can't pretend to be another member towards a third
person. A 1:1 call also shows a 4-emoji key derived from both DTLS fingerprints
(SHA-256, 24 bits, the same on both screens); comparing it proves nobody is in the
middle even if a DM key had been stolen. Calls to a contact whose security key
changed are refused until the change is reviewed, like messages.

**Signalling documents** (all with an `expireAt` TTL of 24 h):

* `calls/{id}` — who may join (`members`), who is in (`joined`), status.
* `calls/{id}/peers/{uid}` — `{uid, session, joinedAt, heartbeat}`; a heartbeat every
  10 s, entries older than 35 s count as gone. `session` is random per join, so a
  page reload replaces the old connection cleanly.
* `calls/{id}/signals/{id}` — `{from, to, ct, at}`, `ct` = sealed
  `{payload, senderSession, recipientSession, seq}`; the recipient deletes it after
  reading.

**Connection setup.** For each pair the participant with the smaller uid sends the
offer, so offers never collide. The offer always negotiates one audio and one video
transceiver plus a data channel; turning the camera on, switching cameras or sharing
the screen later is `replaceTrack` with no renegotiation. ICE candidates are batched
(one encrypted write per ~120 ms) and may arrive before the offer (they're held).
If a connection drops, the offerer does an ICE restart after 4 s (up to 3 times).
Mic/camera/screen state travels over the data channel (also inside DTLS), not
through Firestore. Speaking indicators use `getSynchronizationSources()` audio
levels for others and a Web Audio analyser for yourself.

**1:1 flow.** The caller creates `calls/{id}` (`status: ringing`, `members:
[caller, callee]`) and joins at once; the callee's listener (`members
array-contains me`) rings; *Accept* sets `status: connected` and joins; WebRTC
connects; either side sets `ended`. `declined` / `busy` (callee already in a call) /
`missed` (no answer in 45 s) / `canceled` end it early. Answering on one device
stops the ringing on the others. The caller writes the call-history message.

**Group flow (Telegram-style "voice chat").** Starting a call in a group creates
`calls/{id}` with `isGroup: true, status: connected` and everyone in the chat as
`members`; members are not rung — they get a "voice chat started" card, a push
notification, and a *Join* bar in the chat header while it runs. Joining adds
yourself to `joined`; the last one to leave sets `ended` and writes the history
message.

### 3.6 Platform layer (desktop and Android shells)

`lib/platform.ts` is the only place that knows whether VoidTalk runs in a browser
or in a native WebView shell, so the same web app can be wrapped for Windows/macOS
(WebView2 / WKWebView) and Android (WebView) later. The app calls `platform.*` for
notifications, the incoming-call UI, keeping a call alive (foreground service /
wake lock), speaker routing, vibration, push tokens and opening links. In a browser
these use web APIs; in a shell they become JSON messages over a small bridge:

* web → native: `window.VoidTalkNative.postMessage(json)` (Android),
  `chrome.webview.postMessage` (WebView2) or `webkit.messageHandlers.voidtalk`
  (WKWebView) — `notify`, `incomingCall`, `dismissCall`, `callActive`, `speaker`,
  `vibrate`, `getPushToken`, `openExternal`;
* native → web: `window.__voidtalk.receive({type, …})` — `pushToken`, `callAction`
  (answer / decline / end from the native call screen), `resume`.

The full message list and the shell requirements (camera/mic permission handling,
media playback without a gesture, https) are documented at the top of the file.
Web push (`getMessaging`) is optional: in a shell the native app's FCM token is
stored instead, and the C++ backend pushes to it the same way. Features a WebView
lacks are detected, not assumed (screen sharing, audio-output selection).

---

## 4. End-to-end encryption

This section describes **E2E v3**. Messages from earlier versions (v1/v2) are still
decrypted but nothing new is encrypted that way; see [§4.7](#47-migration-from-v1v2).

### 4.1 Goal and placement

Only the people in a chat can read what is said in it. That covers text, photos,
files, voice messages, reply quotes, forward labels, chat-list previews and starred
messages. It excludes VoidTalk's operators and Google, whose infrastructure stores
the data. All cryptography runs **in the browser** through the native
**Web Crypto API** (`crypto.subtle`). The C++ backend never sees a key or a plaintext
message.

| Module | Role |
|---|---|
| `src/lib/e2e.ts` | Primitives: key generation, HKDF, AES-GCM sealing, ECDSA signatures, group-key wrapping, safety numbers, file encryption, the device key store. |
| `src/contexts/CryptoContext.tsx` | `CryptoProvider` / `useE2E()`: vault lifecycle, key rotation, contact verification, group-key versions, and the `seal` / `open` API the chat uses. |
| `src/lib/encryptedFiles.ts` | Encrypt-then-upload, download-then-decrypt, `useFileSrc()` for the UI. |
| `src/components/EncryptionGate.tsx` | Full-screen passphrase step: set up, unlock, forgot passphrase. |
| `src/components/EncryptionInfo.tsx` | Per-chat "Encryption" dialog (security code, verify) and the key-change banner. |
| `src/lib/crypto.ts` | **Legacy, read-only** v1/v2 primitives, used only to read old messages. |

### 4.2 Keys

| Key | Algorithm | Lifetime | Where it lives |
|---|---|---|---|
| **Identity key** | ECDSA P-256 | Until the user resets encryption | Public: `users/{uid}.identityKey`. Private: vault. |
| **DM key** (a signed key that is replaced every 30 days) | ECDH P-256 | **Rotated every 30 days**; old ones kept to read history | Public: `users/{uid}.publicKey` + `dmKeys[{pub, sig}]` (each signed by the identity key). Private: vault. |
| **Group key** | 32 random bytes (HKDF input) | One per *version*; a new version whenever membership changes | `chats/{id}/keys/{version}.wrapped[uid]`, encrypted separately to each member. |
| **Message key** | AES-256-GCM | **One message** | Never stored: derived with HKDF from the DM secret or group key plus a random salt. |
| **File key** | AES-256-GCM | One file | Inside the encrypted message envelope. |
| **Personal key** | AES-256-GCM | Account | Vault; seals the user's own data (starred messages). |
| **Vault key** | AES-256-GCM from PBKDF2-SHA-256 (600 000 iterations, 16-byte salt) | Until the passphrase changes | Derived from the **encryption passphrase**; stored on trusted devices as a **non-extractable** `CryptoKey` in IndexedDB. |

#### The vault

All private keys (identity key, every DM key, the personal key) and the list of
contacts' identity keys you have seen (§4.5) form one JSON document. That document
is sealed with the vault key and stored in `users/{uid}/private/keys` as
`{v: 3, kdf: {salt, iterations}, vault}`. The **security rules refuse any other
shape**, so a plaintext private key can never be written to the database again.

* **Setup (once per account):** the user chooses a passphrase of at least 8
  characters. A new identity key and a new DM key are created, and keys from older
  versions are moved into the vault for reading old messages. The sealed vault then
  replaces the old document, which deletes the plaintext backup.
* **Trusted device:** the vault key is kept in IndexedDB as a non-extractable key.
  Scripts can use it but cannot read its bytes, so the app opens without asking for
  the passphrase.
* **New device, after sign-out, or after a passphrase change on another device:**
  the app shows "Unlock your messages" and the passphrase is needed. **Signing out
  deletes the device's keys.**
* **Forgot passphrase:** "Start over with new keys" creates new keys. Old messages
  become unreadable, and contacts see that your security code changed. Nobody,
  including the operator, can recover a forgotten passphrase. That is the point.
* **Two devices:** every vault write is a read-merge-write inside a Firestore
  transaction (key lists and pins are combined), so devices never drop each other's
  keys.
* **Change passphrase:** Settings → "Change encryption passphrase" re-seals the
  vault with a new salt. Other devices are asked for the new passphrase.

### 4.3 Algorithms and why

| Purpose | Choice | Why |
|---|---|---|
| Key agreement | ECDH P-256 | Built into Web Crypto in every browser, including iOS Safari. Constant-time native code, no third-party crypto library, about 128-bit security. X25519 only recently became available in every browser's Web Crypto. |
| Signatures | ECDSA P-256 / SHA-256 | Same reasons, and the same curve. Signs DM keys and group-key wraps. |
| Key derivation | **HKDF-SHA-256** with a random 16-byte salt per message and a context string | Turns the raw ECDH output into proper keys. Gives each **direction** its own key and **each message** its own key, and ties every key to its purpose. |
| Encryption | AES-256-GCM (96-bit IV, 128-bit tag) | Authenticated encryption, hardware-accelerated, and the standard in TLS 1.3. Any tampering makes decryption fail. |
| Passphrase | PBKDF2-SHA-256, 600 000 iterations | The OWASP 2023 recommendation, and the only password-hashing function in Web Crypto (Argon2 is not available there). |
| Safety number | SHA-512 of both identity keys and uids → 60 digits | Short enough to read aloud; the same for both people. |

### 4.4 Formats

**Context strings and associated data** (`e2e.ts`):

```
HKDF info, DM:     voidtalk/dm/v3|<senderPub>|<recipientPub>
HKDF info, group:  voidtalk/group/v3|<chatId>|<version>
AES-GCM AAD:       voidtalk/msg/v3|<chatId>|<messageId>|<senderUid>|<field>
```

Because the associated data names the chat, the message id, the sender and the
field (`body` or `preview`), a ciphertext copied to another message, another chat
or another field, or attributed to another sender, **fails to decrypt**.

**Ciphertexts** (stored in `message.text` and `chat.lastMessageCipher`):

```
DM     e3:<senderPub>:<recipientPub>:<base64(salt16 | iv12 | ciphertext+tag)>
group  g3:<version>:<base64(salt16 | iv12 | ciphertext+tag)>
```

**Message document (v3).** Only routing data is in the clear:

```
{ v: 3, encrypted: true, text: <ciphertext of the envelope>,
  senderId, senderName, senderPhotoURL, timestamp }

envelope (JSON, encrypted) = {
  t:  "message text",
  f:  { url, name, type, size, key, iv, wf: [waveform] },   // attachment
  r:  { messageId, senderId, senderName, text },             // reply quote
  fw: "Forwarded from name"
}
```

The rules **reject** a new message that isn't v3, or that has `fileUrl`, `fileName`,
`fileType`, `waveform`, `replyTo` or `forwardedFrom` in the clear. Call-history
entries (`systemType`) are the exception; they carry no message content.

**Chat-list preview:** the sender seals a one-line description ("hi", "🖼 Photo",
"📎 report.pdf") as field `preview` of the same message id, and stores
`lastMessageCipher`, `lastMessageId` and `lastPreviewBy`. `lastMessage` only says
"🔒 Encrypted message".

**Attachments:** the browser encrypts the bytes with a fresh AES-256-GCM key and
uploads them as `application/octet-stream` under a random name
(`attachments/{chatId}/{uuid}`). The Storage rules accept only that content type.
The URL, key, IV, real name, type and size travel inside the envelope. Readers
download, decrypt and display the file from a local `blob:` URL. Voice messages are
converted to WAV in the browser before encryption, so they play everywhere without
the server's converter. Forwarding decrypts the file and encrypts it again with a
new key for the target chat.

### 4.5 Direct messages and verification

Sending to Bob:

1. Fetch `users/bob` and **verify** that Bob's identity key signed his current
   `publicKey` (`voidtalk/dmkey/v3|bob|<pub>`). If the signature is missing or
   invalid, the message is not sent.
2. Compare Bob's identity key with the one **pinned** in your vault (trust on first
   use). The first time, it is pinned. If it **changed**, sending is blocked and a
   banner appears ("Bob's security code changed") until you accept the new code in
   the Encryption dialog.
3. `secret = ECDH(myDmPriv, bobDmPub)`, then per message
   `key = HKDF(secret, randomSalt, info)`, then AES-GCM with the AAD above.

Reading checks the same signature for the other side's key named in the ciphertext.
If someone (for example, whoever controls the database) substitutes their own key, the
message shows **"⚠️ This message could not be verified"** instead of their text.

**Safety numbers.** Chat menu → *Encryption* shows a 60-digit security code computed
from both identity keys. If two people compare it (in person or on a call) and it
matches, nobody is in the middle. They can then *Mark as verified*. The verified
state is stored in the vault and cleared automatically if the code ever changes.

**Rotation.** When the newest DM key is older than 30 days, the app creates a new
one, saves it in the vault, signs it and publishes it. Contacts verify the new key
through the signature, so rotation does **not** change the security code or trigger
warnings.

### 4.6 Groups

* Each key version is a document `chats/{id}/keys/{version}`:
  `{version, members[], wrapped: {uid: {to, epk, ct, by, sig}}, createdBy}`.
* **Wrapping:** for each member, a one-off ECDH key pair is generated. The group key
  is encrypted to the member's *verified* DM key with HKDF and AES-GCM, bound to
  chat, version and member. The wrap is **signed** by the creator's identity key.
  A member uses a wrap only if the signature is valid and the creator is a member
  of that version.
* **Rotation is automatic:** before sending, the sender compares the current
  version's member list with the chat's participants who have set up encryption.
  If anyone joined, left or was removed, it creates version *n + 1*. That happens in
  one transaction with `chats/{id}.keyVersion`, and the rules allow the version to
  advance only by exactly 1 and only together with its key document. The effect:
  * **removed members can't decrypt anything sent after they left;**
  * **new members can't decrypt messages from before they joined** (as in Signal);
    pre-v3 history is the exception, see §4.7.
* A member who hasn't set up encryption yet simply isn't given a key. The next
  message after they set up creates a new version that includes them.

### 4.7 Migration from v1/v2

Happens automatically, once per account or group, with no action from users other
than choosing a passphrase:

| Before | After |
|---|---|
| `private/keys.privateKeyJWK` (plaintext) | Moved into the sealed vault; plaintext document replaced; plaintext writes forbidden by rules |
| The same DM key for every message, forever | That key is **retired for sending** (it was exposed) and kept only to read old messages; a new signed DM key is used |
| `chats/{id}.encryptionKey` (plaintext group key) | Wrapped per member as key version **0** (read-only, for old messages), then **deleted** from the chat. The group immediately gets a fresh version 1. Members who set up later are given version 0 too, because that history was readable to the group before. |
| `e2:` and bare-base64 messages | Still decrypted with `lib/crypto.ts`; never produced |

Old clients (an outdated, cached PWA) can no longer write: the rules reject plaintext
key backups, plaintext group keys and non-v3 messages.

### 4.8 What is still visible to the operator

| Visible (needed to deliver messages) | Encrypted |
|---|---|
| Who is in which chat, who sent a message and when, unread counts, mute and pin state, encrypted-file sizes | Text, attachments and their names, types and sizes, voice waveforms, reply quotes, forward labels, previews, starred messages, private keys |
| Profile names, photos, usernames; group names and photos | |
| Call records (who called whom, duration) | |

### 4.9 Remaining limitations

1. **Forward secrecy is limited to the 30-day window.** Message keys are unique, but
   all are derived from the DM key of that period. Someone who steals a DM private
   key can read that period's messages. Once the key rotates, new messages are
   safe from that stolen key. Signal-style per-message ratchets would conflict with
   reading full history on every device, which this app offers.
2. **The passphrase is the root of trust.** The operator holds the sealed vault, so
   a weak passphrase can be brute-forced offline (PBKDF2 slows each guess but can't
   rescue `password1`). The app requires 8+ characters and shows a strength meter.
3. **Verification is optional.** Until two people compare security codes, the first
   key seen is trusted (TOFU). Later changes are always flagged.
4. **Inside a group, members aren't authenticated to each other.** Any member holding
   the group key could forge a message that appears to come from another member.
   Outsiders and the operator can't. (Signal solves this with per-sender signing keys.)
5. **Metadata** in §4.8 stays visible, and so do group names and photos.
6. **Call metadata is visible, and group calls are small.** Call media and
   signalling are end-to-end encrypted ([§3.5](#35-calls-webrtc)), but the server sees
   who called whom, when, for how long, and the relay sees the two devices' IP
   addresses when it is used. Mesh topology limits group calls to 8 people; larger
   calls would need an SFU with frame encryption (Insertable Streams + group key).
7. **It is a web app.** The code that does the encryption is downloaded on every
   visit; a compromised deployment could ship code that steals keys. Native apps
   with signed binaries reduce (but don't remove) this risk. *(Not solvable in this
   design.)*

---

## 5. Backend (C++ on Cloud Run)

### 5.1 Why a backend at all

The browser does almost everything directly against Firebase. The backend exists
only for operations that need **secrets or privileges**:

* issuing short-lived TURN relay credentials for calls (HMAC with a server secret);
* sending push notifications (needs FCM admin credentials);
* transcoding voice messages to a format iOS can play (needs ffmpeg);
* writing anonymous daily statistics (clients may not write `stats/`).

**Language:** C++20, built with CMake in a two-stage Docker image
(Debian bookworm-slim; runtime adds `ca-certificates`, `libcurl4`, `libssl3`,
`ffmpeg`). Libraries: cpp-httplib (HTTP server), nlohmann/json, libcurl (outgoing
HTTPS), OpenSSL (RS256 verification, HMAC-SHA1 for TURN credentials, random numbers).

There is **no Firebase Admin SDK for C++**, so the backend talks to Google's REST
APIs directly with OAuth access tokens from the Cloud Run metadata server.

### 5.2 Modules

| File | Responsibility |
|---|---|
| `main.cpp` | Starts the HTTP server; registers routes by `SERVICE_ROLE`; global exception handler (→ `500 {"error":"internal"}`); graceful stop on `SIGTERM`. Eventarc routes always acknowledge with 2xx (errors are logged) so events aren't redelivered for 24 h. |
| `handlers.cpp` | The business logic: `issueIceServers`, `onCallCreated`, `onMessageCreated`, the stats counter and the push on/off switch. |
| `firebase_auth.cpp` | Verifies **Firebase ID tokens** (JWT, RS256) without the Admin SDK: splits the JWT, base64url-decodes, fetches Google's signing certificates (`securetoken@system.gserviceaccount.com`, cached for 1 h, refreshed on an unknown `kid` at most once a minute, always fetched on first use), verifies the signature with OpenSSL, then checks `aud == projectId`, `iss == https://securetoken.google.com/<projectId>`, `exp`, `iat`, `auth_time` (5 min clock skew) and `sub`. Returns the uid. |
| `google_auth.cpp` | Gets an OAuth access token for the service account from the metadata server (cached until one minute before expiry); finds the project id (env `GOOGLE_CLOUD_PROJECT` or metadata). For local runs, `GOOGLE_OAUTH_ACCESS_TOKEN` overrides. |
| `firestore.cpp` | Minimal Firestore REST client: `getDocument`, `queryEquals` (`:runQuery`), `updateStringFields` (PATCH with field mask), `incrementCounters` (`:commit` with `fieldTransforms.increment`), and helpers to read typed values. |
| `firestore_event.cpp` | A hand-written **protobuf decoder** for Eventarc's `DocumentEventData` (`application/protobuf`) that converts it into the same JSON shape the Firestore REST API uses. JSON bodies are accepted too, for testing with curl. |
| `fcm.cpp` | Sends one FCM HTTP v1 message (notification + string data map, TTL, high priority). Reports `Ok`, `Unregistered` (dead token) or error. |
| `storage.cpp` | Parses Firebase download URLs to bucket/path; downloads and uploads objects through the Cloud Storage JSON API; builds new download URLs with a fresh `firebaseStorageDownloadTokens`. |
| `transcode.cpp` | Runs `ffmpeg` with `posix_spawnp` (no shell → no injection): mono, 22.05 kHz, 64 kbit/s MP3. Captures ffmpeg's stderr for errors. |
| `http_client.cpp` | libcurl wrapper (method, headers, body, timeout) with TLS verification on. |
| `util.cpp` | Structured logging to stdout/stderr (Cloud Logging picks it up), base64/base64url, UUIDv4, `getEnv`. |
| `turn/stun.cpp` | STUN/TURN message codec (RFC 8489/8656): attributes, XOR addresses, MESSAGE-INTEGRITY (HMAC-SHA1), FINGERPRINT (CRC-32). |
| `turn/turn_server.cpp` | The relay (separate binary `voidtalk-turn`, see [§5.6](#56-turn-relay-voidtalk-turn)). |
| `turn/main.cpp` | Relay configuration; reads the secret from Secret Manager and the public IP from the VM metadata. |

### 5.3 HTTP API (`voidtalk-api`)

| Route | Auth | Description |
|---|---|---|
| `GET /api/health` | none | `{status, service, role}` |
| `POST /api/ice-servers` | `Authorization: Bearer <Firebase ID token>` | Returns `{iceServers: [{urls}, {urls, username, credential}], ttl}` for `RTCPeerConnection`. |
| `GET /` | none | Health check for Cloud Run |

`/api/ice-servers` step by step:

1. Verify the ID token → uid (401 if invalid; the reason is logged, the token never).
2. Refuse banned users (403).
3. Return the STUN URLs and, if `TURN_URLS` is configured, TURN credentials in the
   standard "TURN REST" form also used by coturn: `username = "<expiry>:<uid>"`,
   `credential = base64(HMAC-SHA1(TURN_SECRET, username))`, valid `TURN_TTL`
   (6 h). The relay recomputes the HMAC, so it needs no database; `Cache-Control:
   no-store`. Without a relay configured, a public STUN server is returned.

### 5.4 Event handlers (`voidtalk-events`)

Eventarc triggers (`google.cloud.firestore.document.v1.created`, protobuf payload):

| Trigger | Document | Route | Handler |
|---|---|---|---|
| `voidtalk-call-created` | `calls/{callId}` | `/events/call-created` | `onCallCreated` |
| `voidtalk-message-created` | `chats/{chatId}/messages/{messageId}` | `/events/message-created` | `onMessageCreated` |

**`onCallCreated`** — increments today's `calls` stat and, if push is enabled in
`system/config`: for a new 1:1 call (`ringing`) pushes "Incoming (Video) Call —
<name> is calling you..." to the callee (`type: call_invite`); for a new group call
pushes "Voice/Video chat started — <name> started a call in <group>" to every other
member (`type: group_call`, at most 50). Data `{type, callId, chatId, callerId,
callType}`; nothing about the media or the keys. An `UNREGISTERED` response clears
the stale token.

**`onMessageCreated`** — increments today's `messages` counter for user messages.
For **legacy** (pre-v3) messages with a plaintext audio attachment in a format iOS
can't play (`audio/webm`, `audio/ogg`, …): download → ffmpeg → upload `.mp3` next to
the original → update the message's `fileUrl`/`fileType`. **v3 messages have no
plaintext `fileUrl`/`fileType`**, so the server can't see, count or convert their
attachments. Voice messages are converted to WAV in the browser before
encryption instead, and `voiceMessages` no longer increases for them.

Statistics are **anonymous daily totals** in `stats/daily_YYYY-MM-DD` — numbers
only, never who or what.

### 5.5 Security properties of the backend

* The TURN secret is random (generated by `deploy.sh`), lives in **Secret Manager**,
  and is injected into `voidtalk-api` and read by the relay VM itself; it never
  appears in the frontend, a `VITE_` variable or VM metadata.
* `voidtalk-events` can't be called from the internet (IAM `run.invoker` only for
  the service account Eventarc uses).
* One dedicated service account with only what it needs: `datastore.user`,
  `storage.objectAdmin`, `firebasecloudmessaging.admin`, `eventarc.eventReceiver`,
  secret accessor, and invoker on the events service.
* The backend bypasses security rules (service account), so every handler checks
  authorisation itself.

---

### 5.6 TURN relay (`voidtalk-turn`)

A STUN/TURN server written for VoidTalk in C++ (RFC 8489 / 8656, IPv4), in
`backend/turn/`. Cloud Run can't receive UDP, so it runs on a small Compute Engine
VM (Container-Optimized OS, host networking), created by `backend/turn/deploy-turn.sh`.

* **Transports:** clients over UDP or TCP on 3478 (TCP gets through networks that
  block UDP); relayed traffic to peers over UDP from ports 49152–49451. One epoll
  event loop, non-blocking sockets.
* **Methods:** Binding, Allocate, Refresh, CreatePermission, ChannelBind, Send/Data
  indications and ChannelData; retransmitted Allocates get the cached answer.
* **Authentication:** long-term credentials with the REST-API username/password
  above; `401` with a stateless HMAC nonce (10 min, bound to the client IP), `438`
  for stale nonces, expired usernames are refused. Every response is signed
  (MESSAGE-INTEGRITY) and carries a FINGERPRINT.
* **Abuse protection:** never relays to private, loopback, link-local, CGNAT,
  multicast or reserved addresses (so a user can't reach the VPC or the metadata
  server); to its own public IP only towards its own relay ports, which are
  delivered internally (two relayed clients on the same server); 32 allocations per
  user, 2000 in total; TCP connections without an allocation close after 60 s; a
  slow TCP reader loses packets instead of growing memory.
* **Privacy:** media is DTLS-SRTP encrypted end to end, so the relay only sees
  opaque packets. Logs contain the uid, duration and byte count of an allocation —
  no addresses, nothing about content.

Tested locally with two headless Chromium peers forced to `iceTransportPolicy:
'relay'` over UDP and TCP (media flowed through the relay), plus wrong-secret and
expired-credential cases (refused).

## 6. Data model (Firestore & Storage)

### 6.1 Firestore collections

| Path | Key fields | Written by |
|---|---|---|
| `users/{uid}` | `uid, username, displayName, email, phone, photoURL, bio, createdAt, lastSeen, fcmToken, identityKey, publicKey, publicKeySig, dmKeys[{pub, sig}], publicKeyHistory[], status ('active'/'banned'), role/type ('admin')` | Owner (privileged fields only by admins/console) |
| `users/{uid}/private/keys` | `v: 3, kdf{salt, iterations}, vault` (sealed; plaintext keys rejected by rules) | Owner only |
| `users/{uid}/private/starred` | `v: 3, data` (starred messages, sealed with the personal key) | Owner only |
| `chats/{chatId}` | `type ('direct'/'group'), participants[], admins[], name, photoURL, participantNames{}, participantPhotos{}, lastMessage ("🔒 Encrypted message"), lastMessageEncrypted, lastMessageCipher, lastMessageId, lastPreviewBy, lastSenderId, updatedAt, unreadCounts{}, mutedBy[], pinnedMessages[], keyVersion, createdAt` (`encryptionKey` only on not-yet-migrated pre-v3 groups) | Participants / group admins |
| `chats/{chatId}/keys/{version}` | `version, members[], wrapped{uid: {to, epk, ct, by, sig}}, legacy (v0 only), createdBy, createdAt` | Participants (create next version; append wraps to v0) |
| `chats/{chatId}/messages/{id}` | v3: `v, encrypted, text (sealed envelope), senderId, senderName, senderPhotoURL, timestamp`. Pre-v3 messages may also have `fileUrl, fileName, fileType, waveform, replyTo{…}, forwardedFrom`. Call history: `systemType, callType, callStatus, callDurationSec` | Sender (backend updates legacy `fileUrl` after transcoding) |
| `calls/{callId}` | `type 'call', chatId, isGroup, callType ('audio'/'video'), callerId, callerName, callerPhotoURL, calleeId (1:1), groupName (group), members[], joined[], status ('ringing'/'connected'/'ended'/'declined'/'busy'/'missed'/'canceled'), startedAt, createdAt, answeredAt, endedAt, expireAt` | Members (each adds/removes only themself in `joined`) |
| `calls/{callId}/peers/{uid}` | `uid, session, joinedAt, heartbeat, expireAt` | That user |
| `calls/{callId}/signals/{id}` | `from, to, ct (sealed SDP/ICE), at, expireAt` | Sender creates; recipient reads/deletes |
| `stories/{id}` | `title, content, type, image/mediaUrl, mediaType, link, status ('draft'/'published'), publishAt, expiresAt, views` | Admins (`views` +1 by anyone) |
| `reports/{id}` | `reporterId, reportedEntityId, entityType, reason, status, timestamp` | Users create; admins review |
| `activities/{id}` | Admin audit log (`actorId`, action, target, time) | Admins, append-only |
| `stats/daily_YYYY-MM-DD` | `date, messages, voiceMessages, calls` | Backend only |
| `system/config` | `registrationOpen, maintenanceMode, pushNotifications` | Admins; readable by everyone (needed before login) |

`participantNames` / `participantPhotos` are snapshots from when the chat was
created; the app shows **live** names and photos from `users/{uid}` and only falls
back to these.

### 6.2 Storage paths

| Path | Contents | Access |
|---|---|---|
| `attachments/{chatId}/{uuid}` | Encrypted files, images, voice messages (`application/octet-stream`); pre-v3 uploads keep their old names (+ transcoded `.mp3`) | Chat participants; ≤ 100 MB; new uploads must be `application/octet-stream`; no overwrite |
| `avatars/{uid}/{file}` | Profile pictures | Read: signed in; write: owner, images ≤ 5 MB |
| `groupAvatars/{chatId}` | Group pictures | Read: signed in; write: group admins, images ≤ 5 MB |
| `stories/{file}` | Story media | Read: signed in; write: app admins, ≤ 50 MB |

### 6.3 Local (browser) storage

* IndexedDB `voidtalk_e2e_v3` — the non-extractable vault key, so a trusted device
  opens without the passphrase. Deleted on sign-out. (The old `voidtalk_e2e` store
  is read once during migration and deleted on sign-out.)
* IndexedDB (Firebase) — Auth session and FCM data.
* `localStorage` — theme, language, viewed stories.

---

## 7. Security rules

Rules are **deny-by-default**; each collection lists the minimum the app needs.
Highlights (`firestore.rules`, `storage.rules`):

* **Users:** readable by any signed-in user (search and public keys). Users create
  their own profile only while registration is open and can't set
  `role/type/status`. They can update their own profile except
  `role/type/status/uid`. Admins can only flip `status` between `active` and
  `banned`, never for themselves or other admins. Deletion is disabled.
  `private/*` is owner-only, and `private/keys` / `private/starred` accept **only
  sealed documents** (`{v, kdf, vault, updatedAt}` / `{v, data}`).
* **Chats:** read by participants. Creating a direct chat allows at most 2
  participants; creating a group requires the creator to be the only admin.
  Participants may update only the "messaging" fields (`lastMessage*`,
  `lastPreviewBy`, `unreadCounts`, `mutedBy` — and only their own uid —,
  `pinnedMessages`, `keyVersion`). `keyVersion` may only go up by exactly 1, and
  only together with its key document. A plaintext `encryptionKey` can only be
  **removed**, never set. Group settings require a group admin; leaving removes only
  yourself. `type` can never change.
* **Group key versions** (`chats/{id}/keys/{v}`): readable by participants; created
  by a participant as themselves, only for `v ≤ keyVersion`, with a fixed schema.
  Updates may only **add** wraps (and members). Existing wraps can't be changed or
  removed.
* **Messages:** read/delete by participants; create only as yourself
  (`senderId == me`) and not while banned. A new message must be **v3 encrypted** with
  no plaintext content fields (call-history entries excepted). You can edit only
  your own messages, and never add plaintext content fields to them.
* **Calls:** created only by a chat participant as themself, with `members` a subset
  of that chat's participants (≤ 50), only themself in `joined`; a 1:1 call needs
  exactly caller + callee, a group call a group chat. Members read and update the
  status; identities, members, chat and type are immutable; `joined` changes only
  by the caller's own uid (≤ 8). `peers/{uid}`: only your own entry, fixed fields.
  `signals`: `from == me`, both ends members, only `from/to/ct/at/expireAt` (no
  plaintext SDP), `ct` ≤ 64 KB, readable/deletable only by sender and recipient,
  never editable. Verified with 33 cases through the Rules test API.
* **Stories:** users see only published stories and may only do `views + 1`.
* **Reports:** strict schema on create; only admins read/update; never deleted.
* **Activities:** append-only admin audit log. **Stats:** backend-only writes.
* **Storage:** attachment access follows chat membership by reading Firestore from
  Storage rules (cross-service rules); new attachments must be ciphertext
  (`application/octet-stream`).
* **Banned users** can't create chats, messages, calls or reports (`notBanned()`).

`database.rules.json` (Realtime Database, `status/{uid}`) is a leftover: the
current app keeps presence in Firestore and doesn't use the Realtime Database.

---

## 8. Key flows, step by step

### 8.1 Sending a direct message

```mermaid
sequenceDiagram
  participant A as Alice's browser
  participant FS as Firestore
  participant B as Bob's browser
  participant EV as voidtalk-events

  A->>FS: get users/bob (identityKey, publicKey, publicKeySig)
  A->>A: verify signature, compare identity with pinned key
  A->>A: ECDH(aliceDmPriv, bobDmPub) → HKDF(salt, info) → per-message AES key
  A->>A: AES-GCM(envelope, AAD = chat|msgId|alice|body) → "e3:alicePub:bobPub:…"
  A->>FS: set chats/{id}/messages/{msgId} {v: 3, text: ciphertext, …}
  A->>FS: update chats/{id} {lastMessageCipher (sealed preview), lastMessageId, unreadCounts}
  FS-->>B: snapshot (new message)
  B->>FS: get users/alice → verify alicePub is signed by Alice's identity
  B->>B: ECDH(bobDmPriv, alicePub) → HKDF → decrypt (AAD must match)
  FS-->>EV: Eventarc "document created"
  EV->>FS: increment stats/daily_… (messages)
```

### 8.2 Voice message

1. The browser records audio, converts it to **WAV** (which plays on every
   platform, iOS included) and draws the waveform.
2. The WAV is encrypted with a random file key and uploaded as opaque bytes to
   `attachments/{chatId}/{uuid}`.
3. The URL, file key, type and waveform go into the encrypted message envelope.
   Recipients download, decrypt and play it from a local `blob:` URL.
4. The server can't read it, so it doesn't convert it. Server-side MP3 conversion
   only still applies to old, unencrypted voice messages.

### 8.3 A one-to-one call

```mermaid
sequenceDiagram
  participant C as Caller
  participant FS as Firestore
  participant EV as voidtalk-events
  participant API as voidtalk-api
  participant R as Callee
  participant T as voidtalk-turn

  C->>C: getUserMedia (inside the click)
  C->>API: POST /api/ice-servers (Bearer ID token)
  API-->>C: STUN + TURN credentials (6 h)
  C->>FS: create calls/{id} {status: ringing, members, calleeId}
  C->>FS: peers/{caller} (heartbeat)
  FS-->>EV: call created
  EV->>R: FCM push "Incoming call" (if the app is closed)
  FS-->>R: snapshot: incoming call → ringing UI
  R->>FS: update {status: connected, joined += callee}, peers/{callee}
  Note over C,R: smaller uid creates the offer
  C->>FS: signals/{id} {ct: E2E-sealed offer}
  R->>FS: signals/{id} {ct: E2E-sealed answer}, ICE batches
  C-->>R: ICE checks: direct path if possible
  C-->>T: …otherwise relayed (both sides allocate on the TURN server)
  Note over C,R: DTLS-SRTP media, fingerprints authenticated by the E2E keys
  C->>FS: update {status: ended} + call-history message
```

Group calls work the same way between every pair of participants (see
[§3.5](#35-calls-webrtc)).

### 8.4 Sign-up

1. `createUserWithEmailAndPassword` (Firebase Auth).
2. Signed in → check the username is free.
3. Write `users/{uid}` (rules check registration is open).
4. On failure, delete the new auth user.
5. The encryption gate asks for an **encryption passphrase**. The app then creates
   the identity key and the first DM key, seals them into the vault, and publishes
   the public keys with signatures.

### 8.5 Admin actions

The admin panel reads users, reports and stats directly from Firestore (rules
require `role/type == 'admin'`). Ban/unban updates `users/{uid}.status`; the banned
user's app sees it immediately through its live listener and shows the
"suspended" screen. Every admin action writes an entry to `activities`
(append-only).

---

## 9. Configuration, secrets and deployment

### 9.1 Frontend (`.env`, build time)

`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`,
`VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`,
`VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_VAPID_KEY`. These are public by design.
**Never** put a secret in a `VITE_` variable — it ends up in the JavaScript bundle.

### 9.2 Backend (Cloud Run)

| Variable | Service | Source |
|---|---|---|
| `SERVICE_ROLE` | both | `api` / `events` |
| `GOOGLE_CLOUD_PROJECT` | both | `<your-project-id>` |
| `TURN_SECRET` | api | Secret Manager `turn-secret:latest` (random, created by `deploy.sh`) |
| `TURN_URLS` / `STUN_URLS` | api | the relay VM's static IP (`deploy.sh` looks it up); empty → public STUN |
| `TURN_TTL` | api | credential lifetime in seconds (default 21600) |
| `EXTERNAL_IP`, `TURN_SECRET_RESOURCE`, `RELAY_MIN_PORT`/`RELAY_MAX_PORT` | relay VM | set by `turn/deploy-turn.sh` |
| `PORT` | both | set by Cloud Run (8080) |

### 9.3 Deploying

| What | Command |
|---|---|
| Backend (build image with Cloud Build, deploy both services; first run also enables APIs, creates the service account, the TURN secret, TTL policies and Eventarc triggers) | `cd backend && ./deploy.sh` (later: `SKIP_SETUP=1 ./deploy.sh`) — Git Bash on Windows |
| Call relay (build image, static IP, firewall, VM; later runs update it) | `cd backend && ./turn/deploy-turn.sh`, then `./deploy.sh` again so the API hands out its address |
| Web app | `npm run build` then `firebase deploy --only hosting` |
| Rules | `firebase deploy --only firestore:rules,storage` |

Local development: `npm run dev` (Vite proxies `/api` to `localhost:8080`) and
the backend container with `SERVICE_ROLE=all` (see *Run the backend locally* in `README.md`).

---

## 10. Known limitations and suggested next steps

Remaining encryption limitations are in [§4.9](#49-remaining-limitations). Others:

| Area | Limitation | Suggested change |
|---|---|---|
| Groups | Members aren't authenticated to each other | Per-sender signing keys (Signal's "sender keys") |
| Key backup | Passphrase strength decides offline brute-force resistance | Optionally unlock with a passkey (WebAuthn PRF) |
| Metadata | Group names/photos in the clear | Seal them with the group key (must be re-sealed on each rotation) |
| Push | Only calls trigger push; new messages notify only while the app is open | Add a push in `onMessageCreated` (content-free text, e.g. "New message from Alice") |
| Usernames | Uniqueness is check-then-write (two simultaneous sign-ups could race) | Reserve names in a `usernames/{name}` collection created in a transaction / guarded by rules |
| Chat writes | `unreadCounts` is read-modify-write from clients | Use `increment()` per participant field |
| Scale | The client listens to *all* messages of *all* chats (for cross-chat search) | Paginate message listeners; server-side or on-device search index |
| Presence | Polling-style `lastSeen` every minute | Realtime Database `onDisconnect` for instant online/offline |
| Calls | Mesh: ≤ 8 people per group call; one relay VM | SFU with frame encryption for big calls; more relay regions |

---

## 11. Repository layout

```
VoidTalk/
├─ README.md                Overview, setup, local backend, troubleshooting
├─ ARCHITECTURE.md          ← this document
├─ firebase.json            Hosting (dist/, /api/** rewrite to Cloud Run), rules files
├─ firestore.rules          Firestore security rules
├─ storage.rules            Storage security rules
├─ database.rules.json      Realtime Database rules (leftover, see §7)
├─ cors.json                Storage bucket CORS config
├─ vite.config.js           Vite + PWA + Tailwind
├─ index.html
├─ public/                  Icons, ringtone, firebase-messaging-sw.js, assets/
├─ src/
│  ├─ App.jsx, main.jsx, firebase.js, index.css
│  ├─ contexts/             AuthContext, CryptoContext, CallContext, ThemeProvider, LanguageContext
│  ├─ hooks/                useUserSearch
│  ├─ lib/                  e2e, encryptedFiles, crypto (legacy), calls/ (WebRTC), platform, notifications, chat-ui, utils, …
│  ├─ components/           messenger + chat-* (current UI), AdminPanel, Auth,
│  │                        CallScreen (calls UI), StoriesList, info-panel, panel-ui, ProfileSettings,
│  │                        people-panels, message-selection, ui/ (shadcn)
├─ backend/
│  ├─ src/                  C++ API + event handlers (see §5.2)
│  ├─ turn/                 C++ STUN/TURN relay, its Dockerfile and deploy-turn.sh (§5.6)
│  └─ CMakeLists.txt, Dockerfile, deploy.sh
```

