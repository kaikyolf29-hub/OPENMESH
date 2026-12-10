# OpenMesh

[Read in English](README.md)

O OpenMesh oferece uma API compatível com a OpenAI que reúne provedores de nuvem e motores
locais. A CLI aceita `openmesh` e `om`. O Mesh Go reúne APIs gratuitas e motores locais.
O Mesh Pro usa chaves próprias de provedores pagos. O Kanata 3.1 cria vídeos e modelos 3D
como jobs de mídia assíncronos pelo fal.ai: adicione uma credencial com `"provider": "fal"` em
`credentials`, envie `POST /v1/media/jobs` e consulte `GET /v1/media/jobs/{id}`.

## Rodar localmente

Use Node.js 22.12+ e pnpm 10.28.0. Rode `corepack enable`, `pnpm install` e `pnpm build`.
Copie [`openmesh.config.example.json`](openmesh.config.example.json) para `openmesh.config.json`.
Preencha as variáveis de ambiente dos provedores desejados na sessão do terminal ou em um `.env`
local baseado no [exemplo](.env.example). Para usar um plano gratuito, confira o plano da conta
antes de cadastrar a chave.

```sh
node packages/cli/dist/bin.mjs serve
```

O endereço padrão é `http://127.0.0.1:11471/v1`. Configure essa URL no Open WebUI ou em um SDK
compatível com a OpenAI. Exemplo em Python:

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11471/v1", api_key="local")
response = client.chat.completions.create(
    model="mesh-go",
    messages=[{"role": "user", "content": "Responda com um oi."}],
)
print(response.choices[0].message.content)
```

- `om models` lista os modelos virtuais.
- `om status` mostra o estado dos provedores e qual modelo real respondeu por último.
- `om logs` mostra até 30 linhas recentes do servidor no diretório de trabalho.
- `om config --lang pt` muda o idioma da CLI.
- `om config set server.port 11500` grava a porta. `om config get server.port` exibe o valor.
- `om --about` mostra informações sobre a CLI.

Para perfis, use chaves como `profiles.mesh-go.defaultEffort`. Para chaves avulsas que
contêm ponto, use colchetes com aspas, como em `'server.modelAliases["claude-custom.1"]'`.

### Claude Code e SDK da Anthropic

O mesmo servidor também fala a API Messages da Anthropic (`POST /v1/messages`), então o Claude
Code e os SDKs da Anthropic funcionam com ele. Use a URL do servidor sem `/v1`:

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:11471
export ANTHROPIC_AUTH_TOKEN=local   # a chave de server.apiKeyEnv, ou qualquer texto sem chave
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
    messages=[{"role": "user", "content": "Responda com um oi."}],
)
print(message.content[0].text)
```

Nomes de modelos do Claude (`claude-*`) também funcionam: `server.modelAliases` manda os nomes
Haiku para o Mesh Go e os outros para o Mesh Pro. A chave pode ir em `x-api-key` ou em
`Authorization: Bearer`. Os IDs de antes da troca de nome (`modal-m1.0-pro`, `titan-t1-ultra`,
`studio-v1-max`) continuam funcionando.

### Codex e SDK Responses da OpenAI

No Codex, defina os valores abaixo em `~/.codex/config.toml`. Para um modelo publicado do Ignis, use o ID exato do modelo e a URL base que o OpenMesh exibir. Defina `OPENMESH_API_KEY` com a chave da publicação ou com a chave configurada no servidor local. Em um servidor local com autenticação desativada, basta um valor preenchido.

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

O endpoint transmite texto, resumos de raciocínio e chamadas de funções executadas pelo cliente. Aplicativos com o SDK da OpenAI podem usar `client.responses.create(model=..., input=..., store=False)`. A cada continuação, envie as mensagens anteriores, as chamadas de funções e seus resultados. Ferramentas hospedadas, como busca na web, dependem de um serviço externo.

### Provedores

- **Groq, NVIDIA NIM e Google AI Studio** têm presets. A configuração de exemplo sugere modelos.
  Cotas e disponibilidade dependem do modelo e da conta.
- **Ignis** usa a porta configurada no próprio motor. A porta padrão é `11470`. Use
  `model: "default"` para preferir o modelo de conversa já carregado. Para escolher outra
  porta, aponte o `baseUrl` da credencial para um endereço local, como `http://127.0.0.1:11480`.
- **Ollama** usa `http://127.0.0.1:11434/v1` por padrão. Inicie o Ollama e informe no candidato
  o nome de um modelo já instalado.
- **Provedor personalizado:** configure `provider: "openai-compatible"`, `baseUrl` e `apiKeyEnv`.
  Adicione um candidato indicando o `id` da credencial e o modelo real no provedor. O arquivo
  de exemplo inclui um candidato desativado. Defina `server.exposeRealModelHeaders` como `false`
  para desligar `X-OpenMesh-Provider` e `X-OpenMesh-Model`.

A [API do GitHub Models](https://docs.github.com/en/github-models) foi encerrada. O
[plano gratuito de chat do OpenCode Console](https://opencode.ai/docs/console/models/) exige o
cliente OpenCode.

## Empacotar e contribuir

Rode `pnpm lint`, `pnpm build`, `pnpm typecheck` e `pnpm test` antes de abrir um PR. Após o build,
rode `npm pack` em `packages/cli`. Teste o pacote com
`npm exec --yes --package=./openmesh-cli-0.0.0.tgz -- om --help`. O tarball tem os comandos
`openmesh` e `om`. O workflow no GitHub valida o pacote com `npm publish --dry-run`.

Veja também a [especificação](docs/SPEC.md), a [arquitetura](docs/ARCHITECTURE.md) e o
[roadmap](docs/ROADMAP.md).
