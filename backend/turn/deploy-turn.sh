#!/usr/bin/env bash
# Builds the C++ TURN relay and runs it on a small Compute Engine VM.
# (Cloud Run can't receive UDP, which calls need.)
#
# Usage (Git Bash, WSL, macOS/Linux or Cloud Shell), from the backend/ folder:
#   ./turn/deploy-turn.sh            # first run: creates IP, firewall and VM; later runs: new image + restart
#   ../backend/deploy.sh             # then redeploy the API so it hands out credentials for this relay
#
# Costs: an e2-micro VM (~US$7/month in Europe; free tier only in some US regions)
# plus network egress for calls that can't connect directly (roughly 0.5–1 GB per
# hour of relayed video). Direct calls don't touch the relay.
set -euo pipefail

cd "$(dirname "$0")/.."   # backend/
PROJECT_ID="${PROJECT_ID:-$(sed -n 's/.*"default": *"\([^"]*\)".*/\1/p' ../.firebaserc 2>/dev/null)}"
PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID or create .firebaserc (see .firebaserc.example)}"
REGION="${REGION:-europe-west1}"
ZONE="${ZONE:-${REGION}-b}"
MACHINE="${MACHINE:-e2-micro}"
REPO="${REPO:-voidtalk}"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/turn"
TAG="$(date +%Y%m%d-%H%M%S)"
SA="voidtalk-backend@${PROJECT_ID}.iam.gserviceaccount.com"   # created by deploy.sh
VM="voidtalk-turn"
IP_NAME="voidtalk-turn-ip"
MIN_PORT="${RELAY_MIN_PORT:-49152}"
MAX_PORT="${RELAY_MAX_PORT:-49451}"

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) export MSYS_NO_PATHCONV=1; gcloud() { gcloud.cmd "$@"; } ;;
esac
gcloud config set project "$PROJECT_ID" >/dev/null

echo "▶ APIs"
gcloud services enable compute.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com secretmanager.googleapis.com
gcloud iam service-accounts describe "$SA" >/dev/null 2>&1 || { echo "Run ./deploy.sh once first (it creates the service account and the TURN secret)."; exit 1; }
gcloud secrets describe turn-secret >/dev/null 2>&1 || { echo "Run ./deploy.sh once first (it creates the TURN secret)."; exit 1; }
for role in roles/artifactregistry.reader roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:${SA}" --role="$role" --condition=None >/dev/null
done

echo "▶ Building ${IMAGE}:${TAG}"
BUILD_CFG="$(mktemp)"
cat > "$BUILD_CFG" <<EOF
steps:
- name: gcr.io/cloud-builders/docker
  args: ['build', '-f', 'turn/Dockerfile', '-t', '${IMAGE}:${TAG}', '-t', '${IMAGE}:latest', '.']
images: ['${IMAGE}:${TAG}', '${IMAGE}:latest']
EOF
gcloud builds submit --config "$BUILD_CFG" .
rm -f "$BUILD_CFG"

echo "▶ Static IP"
gcloud compute addresses describe "$IP_NAME" --region "$REGION" >/dev/null 2>&1 || \
  gcloud compute addresses create "$IP_NAME" --region "$REGION"
IP="$(gcloud compute addresses describe "$IP_NAME" --region "$REGION" --format='value(address)')"

echo "▶ Firewall: STUN/TURN on 3478 (udp+tcp) and the relay ports ${MIN_PORT}-${MAX_PORT}/udp"
gcloud compute firewall-rules describe voidtalk-turn >/dev/null 2>&1 || \
  gcloud compute firewall-rules create voidtalk-turn --direction=INGRESS --target-tags=voidtalk-turn \
    --allow="udp:3478,tcp:3478,udp:${MIN_PORT}-${MAX_PORT}" --source-ranges=0.0.0.0/0

# Container-Optimized OS + a systemd unit that runs the relay with host networking.
# The secret is read from Secret Manager by the relay itself (VM service account),
# so it never appears in instance metadata.
USER_DATA="$(mktemp)"
cat > "$USER_DATA" <<EOF
#cloud-config
write_files:
- path: /etc/systemd/system/voidtalk-turn.service
  permissions: '0644'
  content: |
    [Unit]
    Description=VoidTalk TURN relay
    Wants=network-online.target docker.service
    After=network-online.target docker.service
    [Service]
    Environment=HOME=/home/voidtalk
    ExecStartPre=/bin/mkdir -p /home/voidtalk
    ExecStartPre=/usr/bin/docker-credential-gcr configure-docker --registries=${REGION}-docker.pkg.dev
    ExecStartPre=-/usr/bin/docker rm -f voidtalk-turn
    ExecStartPre=/usr/bin/docker pull ${IMAGE}:latest
    ExecStart=/usr/bin/docker run --rm --name voidtalk-turn --network host \\
      -e EXTERNAL_IP=${IP} -e RELAY_MIN_PORT=${MIN_PORT} -e RELAY_MAX_PORT=${MAX_PORT} \\
      -e TURN_SECRET_RESOURCE=projects/${PROJECT_ID}/secrets/turn-secret/versions/latest \\
      ${IMAGE}:latest
    ExecStop=/usr/bin/docker stop voidtalk-turn
    Restart=always
    RestartSec=5
    [Install]
    WantedBy=multi-user.target
runcmd:
- systemctl daemon-reload
- systemctl enable --now voidtalk-turn.service
EOF

if gcloud compute instances describe "$VM" --zone "$ZONE" >/dev/null 2>&1; then
  echo "▶ Updating $VM (restarts the relay; calls in progress reconnect)"
  gcloud compute instances add-metadata "$VM" --zone "$ZONE" --metadata-from-file=user-data="$USER_DATA"
  gcloud compute ssh "$VM" --zone "$ZONE" --command "sudo systemctl restart voidtalk-turn" 2>/dev/null \
    || gcloud compute instances reset "$VM" --zone "$ZONE"
else
  echo "▶ Creating $VM ($MACHINE in $ZONE)"
  gcloud compute instances create "$VM" --zone "$ZONE" --machine-type "$MACHINE" \
    --image-family=cos-stable --image-project=cos-cloud \
    --address "$IP" --tags voidtalk-turn \
    --service-account "$SA" --scopes cloud-platform \
    --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
    --metadata-from-file=user-data="$USER_DATA"
fi
rm -f "$USER_DATA"

echo "✔ TURN relay at ${IP}:3478 (udp/tcp)."
echo "  Now redeploy the API so calls use it:  ./deploy.sh   (or SKIP_SETUP=1 ./deploy.sh)"
