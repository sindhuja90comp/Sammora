# Sammora

Open-source local-first conversational AI reference implementation (React + Fastify + Ollama).

## Project layout

- `frontend/` React + Vite + TypeScript UI
- `backend/` Fastify API + local model adapter (Ollama)

## Quick start (local)

1. Install dependencies:
   - `npm install`
2. Start Ollama and pull a model:
   - `ollama serve`
   - `ollama pull llama3.1:8b`
3. Start backend:
   - `npm run dev:backend`
4. Start frontend:
   - `npm run dev:frontend`
5. Open:
   - `http://localhost:5173`

## Default behavior

- 10-minute guided conversation timer
- `/forget`, `/memory`, `/no-store` commands
- Privacy-first (`no-store` enabled by default)
- Local fallback responses if Ollama is unavailable
