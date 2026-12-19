# ── Build stage ──────────────────────────────────────────────────────────────
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential cmake ca-certificates libcurl4-openssl-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY CMakeLists.txt .
COPY src ./src
COPY turn ./turn
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
    && cmake --build build --target voidtalk-backend -j"$(nproc)" \
    && strip build/voidtalk-backend

# ── Runtime stage ────────────────────────────────────────────────────────────
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates libcurl4 libssl3 ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/build/voidtalk-backend /usr/local/bin/voidtalk-backend
RUN useradd --system --uid 10001 voidtalk
USER voidtalk
ENV PORT=8080
EXPOSE 8080
CMD ["/usr/local/bin/voidtalk-backend"]
