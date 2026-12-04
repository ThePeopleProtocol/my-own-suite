FROM node@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
WORKDIR /app
COPY server.cjs /app/server.cjs
RUN chmod 0644 /app/server.cjs
USER node
EXPOSE 8080
CMD ["node", "/app/server.cjs"]
