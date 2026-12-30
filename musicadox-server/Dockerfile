FROM node:20-slim

RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 python-is-python3 ffmpeg ca-certificates curl && \
    curl -L "https://github.com" -o /usr/local/bin/yt-dlp && \
    chmod a+rx /usr/local/bin/yt-dlp && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-package-lock

COPY . .

EXPOSE 3000
CMD ["npm", "start"]
