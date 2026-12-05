FROM node:25-alpine
WORKDIR /app
RUN apk add --no-cache ffmpeg
RUN npm install -g pnpm@10
COPY package.json pnpm-lock.yaml ./
RUN pnpm install
COPY . .
RUN pnpm run build
CMD ["pnpm", "start"]
