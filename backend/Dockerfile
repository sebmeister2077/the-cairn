FROM python:3.12-slim-bookworm

# Native libraries needed by OpenCV / RapidOCR (same list as railpack.json).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# MALLOC_ARENA_MAX: glibc otherwise creates up to 8 heaps per core, and memory
# freed after a rebuild stays stranded in them.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    MALLOC_ARENA_MAX=2 \
    TMPDIR=/data/tmp \
    CONTRIBUTE_DATA_DIR=/data/contribute \
    TOPS_MAP_LOG_DIR=/data/logs

WORKDIR /app

COPY requirements.txt .
RUN TMPDIR=/tmp pip install --no-cache-dir -r requirements.txt

COPY . .

# Precompile: ingests and rebuilds start a fresh Python process each time, and
# the runtime user cannot write .pyc files here.
RUN python -m compileall -q . \
    && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app \
    && mkdir -p /data/tmp /data/contribute /data/logs \
    && chown -R app /data

USER app
VOLUME /data
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --start-interval=3s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4)"]

# One worker only: leader election, rebuild coalescing and crash tracking all
# assume a single process per instance.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "25"]
