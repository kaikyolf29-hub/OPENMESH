# OpenMesh

**Unified AI Router & Local/Cloud Orchestrator.**

OpenMesh puts free cloud AI APIs, your own paid keys (OpenAI, Anthropic, Gemini) and the local
**Ignis** engine behind a few fixed virtual models (**Mesh Go**, **Mesh Pro**,
**Kanata 3.1**), served through an OpenAI-compatible endpoint. CLI: `openmesh` / `om`.

[Leia em português](README.pt-BR.md)

OpenMesh Core serves text through Mesh Go and Mesh Pro. Kanata 3.1 makes videos and 3D
models as asynchronous media jobs through fal.ai: add a credential with `"provider": "fal"`
to `credentials`, send `POST /v1/media/jobs` and poll `GET /v1/media/jobs/{id}`.

- Product spec: [docs/SPEC.md](docs/SPEC.md)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Roadmap: [docs/ROADMAP.md](docs/ROADMAP.md)
- Decisions: [docs/DECISIONS.md](docs/DECISIONS.md)
- Rules for contributors and AI agents: [AGENTS.md](AGENTS.md)

## Run locally

Requires Node.js 22.12+ and pnpm 10.28.0. Run `corepack enable`, then `pnpm install` and
`pnpm build`. Copy [`openmesh.config.example.json`](openmesh.config.example.json) to
`openmesh.config.json`. Set the keys for the providers you want to use in your shell or in
a local `.env` based on [`.env.example`](.env.example). Use a provider account with its free
tier enabled if you want to restrict usage to that tier.

```sh
node packages/cli/dist/bin.mjs serve
```

The default endpoint is `http://127.0.0.1:11471/v1`. An OpenAI SDK, Open WebUI, or any client
that lets you set an OpenAI-compatible base URL can use it. For example:

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11471/v1", api_key="local")
response = client.chat.completions.create(
    model="mesh-go",
    messages=[{"role": "user", "content": "Say hello."}],
)
print(response.choices[0].message.content)
```

`om models` lists the virtual models. `om status` shows provider state and the last real
model that answered. `om logs` shows up to 30 recent server log lines in the working directory.
`om config --lang pt` changes the language. `om config set server.port 11500` saves a new port,
and `om config get server.port` prints it. `om --about` describes the CLI.

Set routing options with keys such as `profiles.mesh-go.defaultEffort`. Quote arbitrary
keys that contain dots using brackets, for example `'server.modelAliases["claude-custom.1"]'`.

### Claude Code and the Anthropic SDK

The same server also speaks the Anthropic Messages API (`POST /v1/messages`), so Claude Code
and the Anthropic SDKs can use it. Point them at the server URL without `/v1`:

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:11471
export ANTHROPIC_AUTH_TOKEN=local   # the key from server.apiKeyEnv, or any text without a key
export ANTHROPIC_MODEL=mesh-pro
export ANTHROPIC_DEFAULT_HAIKU_MODEL=mesh-go
claude
```

```python
from anthropic import Anthropic

client = Anthropic(base_url="http://127.0.0.1:11471", api_key="local")
message = client.messages.create(
    model="mesh-pro",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Say hello."}],
)
print(message.content[0].text)
```

Claude model names (`claude-*`) work too: `server.modelAliases` sends Haiku names to Mesh Go
and the others to Mesh Pro. The key can go in `x-api-key` or `Authorization: Bearer`. The ids
used before the rename (`modal-m1.0-pro`, `titan-t1-ultra`, `studio-v1-max`) still work.

### Codex and the OpenAI Responses SDK

In Codex, set the following values in `~/.codex/config.toml`. For a published Ignis model, use its exact model ID and the base URL shown in OpenMesh. Set `OPENMESH_API_KEY` to the publication key or the local server’s configured API key. For local servers with authentication disabled, any nonempty environment value works.

```toml
model = "mesh-go"
model_provider = "openmesh"
web_search = "disabled"

[model_providers.openmesh]
name = "OpenMesh"
base_url = "http://127.0.0.1:11471/v1"
env_key = "OPENMESH_API_KEY"
wire_api = "responses"
```

The endpoint streams text, reasoning summaries and client-executed functions. Applications using the OpenAI SDK can call `client.responses.create(model=..., input=..., store=False)`. Send previous messages, function calls and their outputs with each continuation. Built-in hosted tools require an external service.

### Providers

- **Groq, NVIDIA NIM, and Google AI Studio** have OpenAI-compatible presets. The sample
  configuration suggests models. Quotas and availability depend on the model and your account.
- **Ignis** uses the port in its own configuration, with `11470` as the default. Use
  `model: "default"` to keep an already loaded chat model. For an explicit port, set its
  credential `baseUrl` to a loopback URL, such as `http://127.0.0.1:11480`.
- **Ollama** uses `http://127.0.0.1:11434/v1` by default. Start Ollama and set the candidate
  to an installed model tag.
- **Custom providers** use a credential with `provider: "openai-compatible"`, `baseUrl` and
  `apiKeyEnv`. Add a candidate that refers to its credential `id` and an upstream model ID.
  The sample contains a disabled example. Set `server.exposeRealModelHeaders` to `false`
  to disable `X-OpenMesh-Provider` and `X-OpenMesh-Model`.

The [GitHub Models API](https://docs.github.com/en/github-models) has been retired. The
[OpenCode Console free chat tier](https://opencode.ai/docs/console/models/) requires the
OpenCode client.

## Package and contribute

Requires Node.js 22.12+ and pnpm (via `corepack enable`).

```bash
pnpm install
pnpm build && pnpm typecheck && pnpm test && pnpm lint
```

Example configuration: [`openmesh.config.example.json`](openmesh.config.example.json) and
[`.env.example`](.env.example).

After building, run `npm pack` from `packages/cli` to create an installable tarball. Test
it locally with `npm exec --yes --package=./openmesh-cli-0.0.0.tgz -- om --help`. The
tarball provides both `openmesh` and `om`. The GitHub workflow builds and checks the package
with `npm publish --dry-run`.
