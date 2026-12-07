# CodyAI Backend

**Think. Code. Create.**

CodyAI Backend is the Node.js, Express.js, MongoDB/Mongoose, Socket.IO, and unified AI orchestration API server powering the **CodyAI** Autonomous Software Engineering Platform.

---

## Backend Architecture

```text
src/
├── config/          # Zod-validated environment config (env.js) and MongoDB lifecycle (db.js)
├── controllers/     # auth, user, project, agent, code, architecture, qa controllers
├── middleware/      # JWT cookie auth, project ownership checks, rate limiters, Zod validate, error handler
├── models/          # Mongoose models (User, Project, AgentRun, GeneratedFile, ArchitectureVersion, ReviewResult, TestResult)
├── routes/          # Express /api/* route modules
├── services/
│   ├── ai/          # agent.service.js, aiProvider.service.js, gemini.service.js, orchestrator.js
│   │   ├── agents/  # agentFactory + requirement, planner, architect, developer, reviewer, debugger, testing (database planned)
│   │   └── providers/ # aiProvider.interface.js, providerRegistry.js, providerFactory.js, gemini.provider.js
│   ├── architecture/ # Architecture generation & version management
│   ├── code/        # Code studio & GeneratedFile immutable versioning
│   ├── qa/          # Reviewer, Debugger, Testing & isolated Docker sandbox runner
│   └── socket/      # Authenticated project:<id> Socket.IO rooms & progress events
├── utils/           # AppError, cookie helpers, safe credential-redacting logger, pathSecurity
├── app.js           # Security headers, CORS, JSON body limits, /api router, error middleware
└── server.js        # HTTP server + Socket.IO initialization + graceful shutdown
```

---

## API Structure

All routes are mounted under `/api` in `src/routes/index.js`:

- `GET /api/health` — Server and MongoDB connection health check (`health.routes.js`)
- `/api/auth/*` — Register, login, logout, current session (`auth.routes.js`)
- `/api/users/*` — Account profile, password update, AI settings (`user.routes.js`)
- `/api/projects/*` — Owned project CRUD, requirements, planner, architecture, code studio, and QA endpoints (`project.routes.js`)
- `/api/agents/*` — Agent catalog, agent runs, cancellation, and orchestration status (`agent.routes.js`)

Real-time updates are emitted over Socket.IO exclusively to verified `project:<id>` rooms (`agent:run:started`, `agent:progress`, `agent:completed`, `agent:failed`, `agent:cancelled`).

---

## Database Configuration

MongoDB is connected via Mongoose in `src/config/db.js` using `MONGODB_URI`.

Core collections & models (`src/models/`):
- `User`
- `Project`
- `AgentRun`
- `GeneratedFile`
- `ArchitectureVersion`
- `ReviewResult`
- `TestResult`

---

## AI Provider Configuration

Active agents route requests through the unified AI layer in `src/services/ai/aiProvider.service.js` and `src/services/ai/providers/`:
- **Google Gemini (`@google/genai`)**: Implemented via `gemini.provider.js` and `gemini.service.js`, configured as the default provider.
- **Database Agent**: Listed in `agentFactory.js` with `"planned"` status.
- **Other providers**: Provider registry entries outside Gemini fail cleanly with `501 PROVIDER_NOT_IMPLEMENTED` until their adapters are registered.
- When `GEMINI_API_KEY` is unset, live generation endpoints fail cleanly with `503` without fabricating responses.

---

## Environment Variables

Copy `.env.example` to `.env` before running locally:

```bash
cp .env.example .env
```

Or on Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Supported variables (`src/config/env.js`):
- `PORT` — HTTP server port (default: `5000`)
- `NODE_ENV` — `development`, `test`, or `production`
- `FRONTEND_URL` — Comma-separated allowed CORS origins (default: `http://localhost:3000`)
- `MONGODB_URI` — MongoDB connection string
- `GEMINI_API_KEY` — Google Gemini API key (keep strictly in `.env`, never commit)
- `GEMINI_MODEL` — Default Gemini model (default: `gemini-2.5-flash`)
- `JWT_SECRET` — Secret used to sign `HttpOnly` JWT tokens (strong random string, at least 32 characters)
- `JWT_EXPIRES_IN` — JWT expiration window (default: `7d`)

---

## Installation

From the `backend/` directory using `npm` (`package-lock.json` is included):

```bash
npm install
```

---

## Development & Test Commands

```bash
# Start development server with nodemon
npm run dev

# Start production / standard server
npm start
```

Automated integration & regression scripts in `backend/scripts/` (require MongoDB and running servers where applicable):

```bash
node scripts/test-day1.js
node scripts/test-day2-auth.js
node scripts/test-day3-projects.js
node scripts/test-day4-requirements.js
node scripts/test-day5-planner.js
node scripts/test-day6-socket.js
node scripts/test-day7-developer.js
node scripts/test-day8-architecture.js
node scripts/test-day9-qa.js
node scripts/test-day10-e2e.js
node scripts/test-phase11-milestone2.js
node scripts/test-phase11-milestone3.js
```
