#!/bin/bash

set -euo pipefail

cd "$(dirname "$0")"

docker pull ollama/ollama:latest

docker run -d \
  -p 11434:11434 \
  ollama/ollama:latest