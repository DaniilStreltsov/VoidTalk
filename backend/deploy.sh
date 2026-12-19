#!/usr/bin/env bash
# Build the C++ backend once and deploy it to Cloud Run as two services,
# then (re)create the Eventarc Firestore triggers.
#
# Usage (Git Bash, WSL, macOS/Linux or Google Cloud Shell):
#   cd backend
#   ./deploy.sh                # full deploy (run turn/deploy-turn.sh once for the call relay)
#   SKIP_SETUP=1 ./deploy.sh   # code-only redeploy (skip APIs/IAM/triggers)
#
# Override any of these with env vars:
set -euo pipefail

# Project: $PROJECT_ID, otherwise the "default" entry of ../.firebaserc.
PROJECT_ID="${PROJECT_ID:-$(sed -n 's/.*"default": *"\([^"]*\)".*/\1/p' "$(dirname "$0")/../.firebaserc" 2>/dev/null)}"
PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID or create .firebaserc (see .firebaserc.example)}"
# Your Firestore database is in eur3 (Europe) and Storage in europe-central2.
# The backend runs in Europe too, so user data stays in the EU.
REGION="${REGION:-europe-west1}"                      # Cloud Run region (must match firebase.json)
FIRESTORE_LOCATION="${FIRESTORE_LOCATION:-eur3}"      # your Firestore location — do not change
TURN_SECRET_NAME="turn-secret"                        # shared by the API and the TURN relay VM
TURN_IP_NAME="voidtalk-turn-ip"                       # static IP created by turn/deploy-turn.sh
REPO="${REPO:-voidtalk}"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/backend:$(date +%Y%m%d-%H%M%S)"
SA_NAME="voidtalk-backend"
SA="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
API_SERVICE="voidtalk-api"
EVENTS_SERVICE="voidtalk-events"

# Git Bash on Windows rewrites arguments that look like paths ("/events/...")
# into Windows paths before gcloud sees them. Turn that off, and use gcloud's
# Windows launcher (the bash launcher needs path conversion to start).
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) export MSYS_NO_PATHCONV=1; gcloud() { gcloud.cmd "$@"; } ;;
esac

cd "$(dirname "$0")"
gcloud config set project "$PROJECT_ID" >/dev/null

if [[ -z "${SKIP_SETUP:-}" ]]; then
  echo "▶ Enabling APIs"
  gcloud services enable run.googleapis.com eventarc.googleapis.com cloudbuild.googleapis.com \
    artifactregistry.googleapis.com firestore.googleapis.com fcm.googleapis.com \
    storage.googleapis.com pubsub.googleapis.com secretmanager.googleapis.com

  echo "▶ Artifact Registry repo"
  gcloud artifacts repositories describe "$REPO" --location="$REGION" >/dev/null 2>&1 || \
    gcloud artifacts repositories create "$REPO" --repository-format=docker --location="$REGION"

  echo "▶ Service account + roles"
  gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || \
    gcloud iam service-accounts create "$SA_NAME" --display-name="VoidTalk backend"
  for role in roles/datastore.user roles/storage.objectAdmin \
              roles/firebasecloudmessaging.admin roles/eventarc.eventReceiver; do
    gcloud projects add-iam-policy-binding "$PROJECT_ID" \
      --member="serviceAccount:${SA}" --role="$role" --condition=None >/dev/null
  done

  echo "▶ Firestore TTL: call documents delete themselves after a day (expireAt)"
  for group in calls peers signals; do
    gcloud firestore fields ttls update expireAt --collection-group="$group" --enable-ttl --async >/dev/null 2>&1 \
      || echo "  (TTL for $group already set or still being created)"
  done
fi

# The TURN shared secret is random and never typed in or shown: the API signs
# short-lived relay credentials with it, the relay VM checks them.
if ! gcloud secrets describe "$TURN_SECRET_NAME" >/dev/null 2>&1; then
  echo "▶ Creating the TURN secret in Secret Manager"
  head -c 32 /dev/urandom | base64 | tr -d '\n' | gcloud secrets create "$TURN_SECRET_NAME" --data-file=- --replication-policy=automatic
fi
gcloud secrets add-iam-policy-binding "$TURN_SECRET_NAME" \
  --member="serviceAccount:${SA}" --role=roles/secretmanager.secretAccessor >/dev/null

# Calls use our own relay once turn/deploy-turn.sh has created it; until then a public STUN server.
TURN_IP="${TURN_IP:-$(gcloud compute addresses describe "$TURN_IP_NAME" --region "$REGION" --format='value(address)' 2>/dev/null || true)}"
if [[ -n "$TURN_IP" ]]; then
  # gcloud gets "@" as the separator below, so the URL lists can contain commas.
  CALL_ENV="TURN_URLS=turn:${TURN_IP}:3478?transport=udp,turn:${TURN_IP}:3478?transport=tcp@STUN_URLS=stun:${TURN_IP}:3478"
  echo "▶ Calls will use the TURN relay at ${TURN_IP}"
else
  CALL_ENV="TURN_URLS="
  echo "▶ No TURN relay yet (run turn/deploy-turn.sh): calls use a public STUN server"
fi

echo "▶ Building image with Cloud Build: $IMAGE"
gcloud builds submit --tag "$IMAGE" .

echo "▶ Deploying $API_SERVICE (public, behind Firebase Hosting /api/**)"
gcloud run deploy "$API_SERVICE" --image "$IMAGE" --region "$REGION" \
  --service-account "$SA" \
  --set-env-vars "^@^SERVICE_ROLE=api@GOOGLE_CLOUD_PROJECT=${PROJECT_ID}@${CALL_ENV}" \
  --set-secrets "TURN_SECRET=${TURN_SECRET_NAME}:latest" \
  --allow-unauthenticated --memory 256Mi --cpu 1 --min-instances 0 --max-instances 5

echo "▶ Deploying $EVENTS_SERVICE (private, Eventarc only)"
gcloud run deploy "$EVENTS_SERVICE" --image "$IMAGE" --region "$REGION" \
  --service-account "$SA" --set-env-vars "SERVICE_ROLE=events,GOOGLE_CLOUD_PROJECT=${PROJECT_ID}" \
  --no-allow-unauthenticated --memory 1Gi --cpu 1 --timeout 300 --concurrency 4 \
  --min-instances 0 --max-instances 10

if [[ -z "${SKIP_SETUP:-}" ]]; then
  gcloud run services add-iam-policy-binding "$EVENTS_SERVICE" --region "$REGION" \
    --member="serviceAccount:${SA}" --role=roles/run.invoker >/dev/null

  create_trigger() {  # name, document pattern, path on the service
    local name="$1" pattern="$2" path="$3"
    if gcloud eventarc triggers describe "$name" --location="$FIRESTORE_LOCATION" >/dev/null 2>&1; then
      echo "  trigger $name already exists"
      return
    fi
    gcloud eventarc triggers create "$name" \
      --location="$FIRESTORE_LOCATION" \
      --destination-run-service="$EVENTS_SERVICE" \
      --destination-run-region="$REGION" \
      --destination-run-path="$path" \
      --event-filters="type=google.cloud.firestore.document.v1.created" \
      --event-filters="database=(default)" \
      --event-filters-path-pattern="document=${pattern}" \
      --event-data-content-type="application/protobuf" \
      --service-account="$SA"
  }

  echo "▶ Eventarc triggers"
  create_trigger voidtalk-call-created    'calls/{callId}'                       /events/call-created
  create_trigger voidtalk-message-created 'chats/{chatId}/messages/{messageId}'  /events/message-created
fi

echo "✔ Backend deployed. Now run from the project root:  firebase deploy --only hosting,firestore:rules,storage"
