# Contract Register — application image (built on an administrator's PC, carried to the intranet server with
# docker save / docker load; see docker/README-docker.md).
#
# Base images are official Docker Hub images pinned by version tag and digest; Python packages are installed only
# with the exact versions and SHA256 hashes in requirements.lock.

# ---- stage 1: compile the Vue templates ahead of time (the page then needs no 'unsafe-eval' in its CSP)
# node 22.23.5
FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS web
WORKDIR /build
COPY docker/precompile/package.json docker/precompile/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY docker/precompile/compile.mjs ./
COPY app/static ./static-src
RUN node compile.mjs ./static-src ./static

# ---- stage 2: the application
# Shared base image of the SIPG intranet (repository sipg-intranet, folder python-base; build it first with
# python-base\build.ps1): python:3.12-slim-bookworm pinned by digest (Python 3.12.16, Debian 12), tzdata,
# TZ=Asia/Jerusalem, PYTHONDONTWRITEBYTECODE / PYTHONUNBUFFERED / PIP_NO_CACHE_DIR / PIP_DISABLE_PIP_VERSION_CHECK,
# non-root user app (uid 1000) owning /app/data.
FROM sipg/python-base:3.12.16-bookworm

ENV CMS_TRUST_PROXY=1

# libgl1 / libglib2.0-0: OpenCV (offline OCR and captcha images)
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.lock .
RUN pip install --require-hashes --no-deps -r requirements.lock

COPY app ./app
COPY --from=web /build/static ./app/static
COPY run.py ./

RUN python -c "import compileall, sys; sys.exit(0 if compileall.compile_dir('/app/app', quiet=1) else 1)"
USER app

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/auth/state', timeout=4)" || exit 1

# Plain HTTP inside the container. The port is published on 127.0.0.1 only; nginx terminates HTTPS and passes the
# visitor's address in X-Real-IP (trusted because CMS_TRUST_PROXY=1).
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-server-header", \
     "--timeout-graceful-shutdown", "20"]
