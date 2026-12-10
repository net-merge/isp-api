FROM oven/bun:1-alpine
WORKDIR /app
COPY package.json tsconfig.json ./
COPY src ./src
ENV PORT=8080 DATA_DIR=/data TRUST_PROXY=1
RUN mkdir -p /data && chown bun:bun /data
VOLUME /data
EXPOSE 8080
USER bun
CMD ["bun", "src/server.ts"]
