# Aukko: Node.js-palvelin, joka palvelee pelisivun ja WebSocket-yhteydet samasta portista.
FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.js cards.js ./
COPY cards/ ./cards/
COPY public/ ./public/
ENV NODE_ENV=production HOST=0.0.0.0
USER node
EXPOSE 3100
CMD ["node", "server.js"]
