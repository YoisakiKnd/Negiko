FROM rust:1-trixie AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
RUN cargo build --locked --release -p negiko-hub -p negikod

FROM rust:1-trixie AS web
ENV NSH_VERSION=v0.10.1 PATH="/root/.local/bin:${PATH}"
RUN apt-get update && apt-get install -y --no-install-recommends clang llvm \
    && rustup target add wasm32-unknown-unknown \
    && cargo install wasm-bindgen-cli --version 0.2.129 --locked \
    && curl -fsSL https://github.com/longbridge/nsh/releases/download/v0.10.1/install.sh -o /tmp/install.sh \
    && sh /tmp/install.sh
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ crates/
COPY app/ app/
COPY scripts/package-mobile.sh scripts/
RUN ./scripts/package-mobile.sh web && test -s app/.nsh/out/web/Negiko/index.html

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git bubblewrap openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 negiko \
    && install -d -m 0700 -o negiko -g negiko /data
WORKDIR /app
COPY --from=server /src/target/release/negiko-hub /src/target/release/negikod /usr/local/bin/
COPY --from=web /src/app/.nsh/out/web/Negiko/ /app/web/
COPY hub.example.toml LICENSE NOTICE ./
USER negiko
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8787/api/v1/health || exit 1
ENTRYPOINT ["negiko-hub", "--bind", "0.0.0.0:8787", "--data-dir", "/data", "--static-dir", "/app/web"]
