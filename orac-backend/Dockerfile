FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY requirements-payslip-pdf.txt ./
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/orac-pdf \
    && /opt/orac-pdf/bin/python -m pip install --no-cache-dir --only-binary=:all: -r requirements-payslip-pdf.txt
ENV ORAC_PAYSLIP_PYTHON=/opt/orac-pdf/bin/python

COPY . .

# Never fall back to development mode (which allows password-less sign-in) if
# the platform forgets to set NODE_ENV. Production still validates STORE_DRIVER and JWT_SECRET.
ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

USER node
CMD ["node", "server.js"]
