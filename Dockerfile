FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# leitura de documentos escaneados (opcional): OCR=sim no .env
ARG OCR=
RUN if [ "$OCR" = "sim" ]; then apk add --no-cache tesseract-ocr tesseract-ocr-data-por poppler-utils; fi
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY db ./db
COPY public ./public
COPY src ./src
COPY scripts ./scripts
RUN mkdir /dados && chown node:node /dados
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]
