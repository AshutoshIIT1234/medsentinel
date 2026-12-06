# Small production image for Cloud Run. The server reads PORT from the environment.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.mjs ./
COPY public ./public
USER node
EXPOSE 8080
ENV PORT=8080
CMD ["node", "server.mjs"]
