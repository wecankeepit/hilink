#!/usr/bin/env bash
# Deploy cleanr-extract to Cloud Run (source deploy via Cloud Build — no local
# Docker needed). Run from this directory.
#
#   ./deploy.sh
#
# Requires: gcloud authenticated with access to the project below.
set -euo pipefail

PROJECT="${CLEANR_PROJECT:-your-project-id}"
REGION="${CLEANR_REGION:-us-central1}"
SERVICE="${CLEANR_SERVICE:-cleanr-extract}"

gcloud run deploy "$SERVICE" \
  --source . \
  --project "$PROJECT" \
  --region "$REGION" \
  --platform managed \
  --allow-unauthenticated \
  --memory 2Gi \
  --cpu 2 \
  --concurrency 2 \
  --max-instances 3 \
  --timeout 300 \
  --set-env-vars "CLEANR_MAX_BYTES=41943040"

echo
echo "Deployed. Service URL:"
gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'
