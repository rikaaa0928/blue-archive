FROM mcr.microsoft.com/dotnet/sdk:10.0-noble

ENV DEBIAN_FRONTEND=noninteractive
ENV UV_LINK_MODE=copy
ENV BA_IN_CONTAINER=1
ENV DOTNET_ROOT=/usr/share/dotnet
ENV PATH="/usr/share/dotnet:${PATH}"
COPY --from=ghcr.io/astral-sh/uv:0.11.32 /uv /uvx /bin/
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates git python3 python3-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ARG UPSTREAM_REF=v3.0.0
RUN git clone --filter=blob:none \
      https://github.com/ZM-Kimu/Blue-Archive-Asset-Downloader . \
    && git checkout --detach "${UPSTREAM_REF}" \
    && git submodule update --init --recursive third_party/Cpp2IL \
    && uv sync --locked --no-dev --extra unitypy \
    && dotnet build /app/third_party/Cpp2IL/LibCpp2IL/LibCpp2IL.csproj -f net10.0
COPY extract-story-tables.py /opt/ba-story-tools/extract-story-tables.py
COPY extract-story-assets.py /opt/ba-story-tools/extract-story-assets.py
COPY jp-unity-6.patch /opt/ba-story-tools/jp-unity-6.patch
RUN git apply /opt/ba-story-tools/jp-unity-6.patch
ENTRYPOINT ["uv", "run", "--no-sync", "ba-downloader"]
