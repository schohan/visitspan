# Execution plane image.
#
# One image runs the private API and the worker. The counting extra and ffmpeg
# are installed here. The YOLOX weights stay on a mounted directory so the
# checksum can be verified on the host without rebuilding the image.
#
# uv sync leaves an editable install of this checkout. config.py then finds
# pnpm-workspace.yaml and treats /app as the workspace root. Compose still
# sets absolute storage paths, which both planes must share.

ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.9.26-python3.12-bookworm-slim
FROM ${UV_IMAGE}

RUN apt-get update \
 && apt-get install --yes --no-install-recommends \
      ca-certificates \
      curl \
      ffmpeg \
      libgl1 \
      libglib2.0-0 \
      libgomp1 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY apps/execution-plane/pyproject.toml apps/execution-plane/uv.lock apps/execution-plane/
RUN cd apps/execution-plane \
 && uv sync --locked --extra counting --no-dev --no-install-project

COPY pnpm-workspace.yaml pnpm-workspace.yaml
COPY apps/execution-plane/src apps/execution-plane/src
RUN cd apps/execution-plane \
 && uv sync --locked --extra counting --no-dev \
 && /app/apps/execution-plane/.venv/bin/python -c "import cv2, fastapi, pymongo, uvicorn"

WORKDIR /app/apps/execution-plane

ENV PATH="/app/apps/execution-plane/.venv/bin:${PATH}"
ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1
ENV UV_NO_SYNC=1
# Strict settings unless the environment says otherwise.
ENV VISITSPAN_ENV=production

# Default only. Compose starts uvicorn on EXEC_API_PORT from the env file.
EXPOSE 8000

CMD ["python", "-m", "visitspan_processing.worker"]
