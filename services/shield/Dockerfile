FROM python:3.13-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app

RUN useradd --system --uid 10001 shield && mkdir -p /data && chown shield /data

COPY pyproject.toml ./
COPY shield ./shield
RUN pip install .

USER shield
ENV SHIELD_DATA_DIR=/data
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=3s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:4100/health')"
CMD ["uvicorn", "shield.main:app_factory", "--factory", "--host", "0.0.0.0", "--port", "4100", "--proxy-headers", "--no-server-header"]
