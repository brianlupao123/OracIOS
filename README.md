# ORAC: operations portal

The operations portal of Orac Systems, an engineering, construction and logistics company in Zimbabwe. It keeps one linked record of a job, from the client's request to the invoice follow-up. Sage Pastel stays the official accounting system.

**Start here:** [What is true today](docs/ORAC_MASTER_MEMORY_AND_TRUTH_DOCUMENT.md) covers what is live, what is not, the rules, and how to release.

## Where it runs

| Part | Host | Address |
| :--- | :--- | :--- |
| Portal | Render | https://orac-industrial-service-portal.onrender.com |
| API | Fly.io (Johannesburg) | https://orac-operations-api.fly.dev |
| New public website | Vercel, separate repository | https://orac-system-web.vercel.app |

Staging has its own portal, API and database, with practice data only. Pushing to `staging` rebuilds the staging portal. Pushing to the release branch changes production.

## What is in this repository

```
OracIOS/
├── orac-backend/        Node.js and Express 5 API
│   ├── src/modules/     one folder per area, for example commercial, hr, fleet
│   ├── tests/
│   └── fly.toml         production settings for Fly.io (no secrets)
├── orac-ios-frontend/   React 18 and Vite portal
│   ├── src/features/    one folder per area
│   └── tests/
├── docs/                system documents
└── .github/workflows/   automatic tests for both parts
```

## Run it on your computer

```bash
git clone https://github.com/brianlupao123/OracIOS.git
cd OracIOS

# 1. The API
cd orac-backend
cp .env.example .env
npm install
npm run dev

# 2. The portal, in a second terminal
cd orac-ios-frontend
cp .env.example .env
npm install
npm run dev
```

## Tests

```bash
cd orac-backend && npm test
cd orac-ios-frontend && npm test && npm run build
```

GitHub runs both on every pull request. Some backend tests need a real database and are skipped without one.

## More documents

- [What is true today](docs/ORAC_MASTER_MEMORY_AND_TRUTH_DOCUMENT.md)
- [Full-stack architecture](docs/ORAC_LOCKED_FULL_STACK_ARCHITECTURE.md) (November 2026)
- [Git handbook](docs/ORAC_IOS_GIT_OPERATIONS_AND_ARCHITECTURE_GUIDE.md) (November 2026)

## License

Proprietary. ORAC Systems (Pvt) Ltd. All rights reserved.
