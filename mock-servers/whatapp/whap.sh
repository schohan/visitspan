#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"

# Whap is not on a registry. Build the local image from ./Dockerfile.
docker build --tag whap:latest .

docker rm --force whap >/dev/null 2>&1 || true

run_args=(
  --name whap
  --add-host host.docker.internal:host-gateway
  -p 3010:3010
  -e WEBHOOK_URL="621234567891:http://host.docker.internal:4321/api/webhooks/whatsapp"
  -e WEBHOOK_SECRET="visitspan-whap-local"
)

# An empty mount would hide the templates baked into the image.
if [ -d templates ]; then
  run_args+=(-v "$(pwd)/templates:/app/templates")
fi

docker run -d "${run_args[@]}" whap:latest server
