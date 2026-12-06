# Thread Collector — 의존성 없는 Node 서버 + 정적 화면
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787

COPY package.json ./
COPY server.js cli.js ./
COPY src ./src
COPY public ./public
COPY fixtures ./fixtures
COPY skills ./skills
COPY AGENTS.md README.md ./

EXPOSE 8787
USER node
CMD ["node", "server.js"]
