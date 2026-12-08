FROM node:24-bookworm-slim
ARG HITLY_REF=91c784e6e0e645618b1a16a5375a5433ed131ec0
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl bash patch && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# Temporary backport of https://github.com/hitly-net/hitly/pull/339; remove when the pinned upstream includes it.
COPY deploy/hitly/provisioning.patch deploy/hitly/workspace-binding.patch deploy/hitly/workspace-navigation.patch /tmp/
RUN curl -fsSL --retry 3 -o /tmp/hitly.tar.gz "https://codeload.github.com/hitly-net/hitly/tar.gz/${HITLY_REF}" \
    && tar -xzf /tmp/hitly.tar.gz --strip-components=1 \
    && rm /tmp/hitly.tar.gz \
    && patch --batch --forward --fuzz=0 -p1 < /tmp/provisioning.patch \
    && patch --batch --forward --fuzz=0 -p1 < /tmp/workspace-binding.patch \
    && patch --batch --forward --fuzz=0 -p1 < /tmp/workspace-navigation.patch \
    && rm /tmp/provisioning.patch /tmp/workspace-binding.patch /tmp/workspace-navigation.patch \
    && rm -rf apps/mobile apps/web apps/mcp examples \
    && npm install --global --force yarn@1.22.22 \
    && yarn install --frozen-lockfile --non-interactive
ENV NEXT_TELEMETRY_DISABLED=1
EXPOSE 3001
# Run the upstream development server for local deployments.
CMD ["bash", "-c", "yarn db:migrate && exec yarn workspace @hitly/app dev --hostname 0.0.0.0"]
