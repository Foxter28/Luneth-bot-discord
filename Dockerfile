FROM node:22-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci --include=dev

COPY . .

CMD ["npm", "start"]
