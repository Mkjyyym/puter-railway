# Puter on Railway — single container.
#
# Starts from the official prebuilt Puter image (backend + GUI + local SDK
# already compiled) and adds:
#   - railway/orchestrator.js : config generation, boot, account + app setup
#   - railway/proxy.js        : single-domain reverse proxy (/api → api.<host>)
#   - railway/apps-manifest.json : the "Everything" apps to register
#
# Data (sqlite database, object store, secrets) lives under /data — mount a
# Railway Volume there for persistence across deploys.

FROM ghcr.io/heyputer/puter:main

USER root
RUN mkdir -p /data /etc/puter /var/puter && \
    chown -R node:node /data /etc/puter /var/puter

COPY --chown=node:node railway/ /opt/puter/railway/

ENV NODE_OPTIONS=--enable-source-maps
ENV PUTER_CONFIG_PATH=/etc/puter/config.json

# Railway routes public traffic to the exposed port.
EXPOSE 4100

# Override the base image healthcheck: probe the real /healthcheck route
# through the proxy (503 while degraded, 200 once healthy).
HEALTHCHECK --interval=30s --timeout=5s --start-period=180s --retries=5 \
    CMD wget -qO- http://127.0.0.1:4100/healthcheck > /dev/null 2>&1 || exit 1

USER node
ENTRYPOINT ["node", "railway/orchestrator.js"]
