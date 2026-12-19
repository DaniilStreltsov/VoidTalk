# Build from the backend/ folder:  docker build -f turn/Dockerfile -t voidtalk-turn .
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential cmake ca-certificates libcurl4-openssl-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY CMakeLists.txt .
COPY src ./src
COPY turn ./turn
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
    && cmake --build build --target voidtalk-turn -j"$(nproc)" \
    && strip build/voidtalk-turn

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4 libssl3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/build/voidtalk-turn /usr/local/bin/voidtalk-turn
RUN useradd --system --uid 10001 voidtalk
USER voidtalk
EXPOSE 3478/udp 3478/tcp
CMD ["/usr/local/bin/voidtalk-turn"]
