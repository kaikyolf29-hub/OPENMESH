# OpenMesh

**Unified AI Router & Local/Cloud Orchestrator.**

OpenMesh puts free cloud AI APIs, your own paid keys (OpenAI, Anthropic, Gemini) and the local
**Ignis** engine behind a few fixed virtual models (**Modal M1.0 Pro**, **Titan T1 Ultra**,
**Studio V1 Max**), served through an OpenAI-compatible endpoint. CLI: `openmesh` / `om`.

> Status: early development (stage 1: core). Not usable yet.

- Product spec: [docs/SPEC.md](docs/SPEC.md)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Roadmap: [docs/ROADMAP.md](docs/ROADMAP.md)
- Decisions: [docs/DECISIONS.md](docs/DECISIONS.md)
- Rules for contributors and AI agents: [AGENTS.md](AGENTS.md)

## Development

Requires Node.js 22.12+ and pnpm (via `corepack enable`).

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm test && pnpm lint
```

Example configuration: [`openmesh.config.example.json`](openmesh.config.example.json) and
[`.env.example`](.env.example).
