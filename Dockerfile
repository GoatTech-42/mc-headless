# mc-headless — headless Minecraft (Fabric; launched version is set by VER in entrypoint.sh) + MineScript 3.2 + dashboard sidecar
#
# Pin the supported wrapper-based base image. The floating upstream build changed layout.
# Use Java 21 for 1.21.11; the Java 25 JRE is copied from the official Temurin image for 26.3.
FROM eclipse-temurin:25-jre-noble@sha256:4d4dcd22a86e89648ddee73ca484ae307df38d26c33a7475fe0b0458d2da2c0e AS java25
FROM 3arthqu4ke/headlessmc:2.10.0@sha256:4886bc1bc2247dab7161eb6da8cbd74b7144a4cfd207fab574f1a561f674a09b
COPY --from=java25 /opt/java/openjdk /opt/java/java25

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8

# --- Python 3.10 ---
# MineScript 3.2 expects `python3` at /usr/bin/python3 on Linux. Base is Ubuntu noble
# (24.04) which ships python3.12 (unsupported by MineScript 3.2), so pull 3.10 from deadsnakes.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates gnupg software-properties-common \
 && add-apt-repository -y ppa:deadsnakes/ppa \
 && apt-get update \
 && apt-get install -y --no-install-recommends python3.10 python3.10-distutils \
 && ln -sf /usr/bin/python3.10 /usr/bin/python3 \
 && ln -sf /usr/bin/python3.10 /usr/bin/python \
 && rm -rf /var/lib/apt/lists/*

# --- Node 20.x (dashboard sidecar, same container) ---
RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/*

# software GL via llvmpipe for headless texture loading
RUN apt-get update \
 && apt-get install -y --no-install-recommends xvfb mesa-utils libgl1 libgl1-mesa-dri \
 && rm -rf /var/lib/apt/lists/*

# /data       = HeadlessMC home (versions, .minecraft, minescript scripts) + logs  [mc-data volume]
# /app/data   = dashboard token  [volume]
# /app/scripts= user scripts baked into the image (copied to minescript dir at runtime)
ENV HMC_HOME=/data \
    MC_GDIR=/data/.minecraft \
    JAVA_XMX=1536M

RUN mkdir -p /data/logs /app/data /app/scripts

COPY package.json server.js camera-capture.py /app/
COPY public/ /app/public/
COPY scripts/ /app/scripts/
COPY mods/ /app/mods/
RUN cd /app && npm install --production

COPY entrypoint.sh /entrypoint.sh
RUN sed -i 's/\r$//' /entrypoint.sh && chmod +x /entrypoint.sh

VOLUME ["/data", "/app/data"]
EXPOSE 3000

ENTRYPOINT ["/bin/bash", "/entrypoint.sh"]
