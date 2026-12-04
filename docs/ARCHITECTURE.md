# OpenMesh — Arquitetura

Documento técnico de referência: stack, estrutura de pastas, contratos entre pacotes e
esquema de dados. O "o quê" está em [SPEC.md](./SPEC.md); o "quando" em [ROADMAP.md](./ROADMAP.md).

Mudou algo aqui? Abra um ADR curto em `docs/adr/NNNN-titulo.md` no mesmo PR.

---

## 1. Princípios

1. **Um núcleo, três cascas.** CLI, Desktop e Web usam o mesmo `packages/core`. Nada de
   lógica de roteamento duplicada em app.
2. **Core não conhece Pro.** `packages/core` e `packages/cli` nunca importam de
   `packages/pro-features`. O Pro se pluga no Core por **hooks** (interfaces definidas no Core).
   Isso permite publicar o Core sozinho.
3. **Contratos antes de implementação.** Tipos e interfaces em `packages/core/src/contracts/`
   são a fronteira entre trabalhos paralelos. Mudar um contrato exige PR próprio.
4. **Sem texto fixo.** Toda string visível vem de `packages/i18n`.
5. **Dinheiro em inteiros.** Valores monetários em micro-dólares (`*_micros`, inteiro, 1 USD = 1.000.000).
6. **Segredos nunca em log.**

## 2. Stack

| Camada | Escolha | Por quê |
|---|---|---|
| Linguagem | **TypeScript** (strict) | Mesmo código no CLI, servidor, Web e UI do Desktop |
| Runtime | **Node.js LTS atual** | Distribuição via npm; sidecar no Desktop |
| Monorepo | **pnpm workspaces + Turborepo** | Cache de build, tarefas por pacote |
| Servidor HTTP | **Hono** | Roda em Node e em edge; mesmo app no local e na nuvem; SSE nativo |
| Validação/config | **Zod** | Schema único para config, payloads e env |
| Banco | **SQLite** local (Desktop/CLI Pro) e **PostgreSQL** na nuvem, via **Drizzle ORM** | Mesmo modelo lógico, dois dialetos |
| UI | **React + Vite + Tailwind**, componentes em `packages/ui` | Mesma UI no Desktop e na Web |
| i18n | **i18next** (UI) + wrapper tipado próprio (`t()` no core/CLI) | Chaves tipadas a partir de `en.json` |
| Desktop | **Tauri 2** | Leve (máquinas de 8 GB), cofre do SO, auto-update, sidecars |
| CLI | **commander** | Simples, binários `openmesh` e `om` |
| Testes | **Vitest** (unit/integração), **Playwright** (E2E UI) | |
| Lint/format | **Biome** + regra custom contra strings fixas | Uma ferramenta só |
| Auth (Web) | **Better Auth** | TS nativo, sessões e OAuth |
| Licença/pagamento | **Lemon Squeezy** (recomendado, ver DECISIONS) | Merchant of record, impostos globais |
| Assinatura de licença | **Ed25519** (JWT EdDSA) | Validação offline |

Use sempre a versão estável atual de cada dependência e confira a documentação oficial no
momento da implementação (APIs de provedores e limites gratuitos mudam com frequência).

## 3. Estrutura de pastas

```
openmesh/
├── AGENTS.md                  # Regras compartilhadas (Codex lê este)
├── CLAUDE.md                  # Importa AGENTS.md + notas do Claude
├── docs/
│   ├── SPEC.md  ARCHITECTURE.md  ROADMAP.md  DECISIONS.md
│   └── adr/                   # Decisões de arquitetura
├── packages/
│   ├── core/                  # [Core, open source] roteador + servidor
│   │   └── src/
│   │       ├── contracts/     # Tipos/interfaces compartilhados (fronteira entre tarefas)
│   │       ├── config/        # Schema Zod + loader (json/yaml/.env)
│   │       ├── virtual-models/# Registro: mesh-go, mesh-pro, kanata-3.1
│   │       ├── effort/        # Resolução do esforço (header/body/sufixo/perfil)
│   │       ├── intent/        # Classificador de intenção
│   │       ├── router/        # Montagem de candidatos + execução
│   │       ├── resilience/    # retry, backoff, circuit breaker, quota tracker
│   │       ├── providers/     # Adaptadores (um por pasta)
│   │       │   ├── openai-compatible/   # base p/ NIM, Groq, GitHub Models, OpenCode...
│   │       │   ├── openai/  anthropic/  gemini/
│   │       │   ├── ollama/  ignis/
│   │       │   └── media/   # meshy/ tripo/ runway/ ... (fase 6)
│   │       ├── server/        # App Hono: /v1/*, /openmesh/*
│   │       ├── hooks/         # Pontos de extensão para o Pro
│   │       └── logging/
│   ├── cli/                   # [Core] binários openmesh / om
│   ├── i18n/                  # [Core] locales/en.json, locales/pt.json + t() tipado
│   │   └── locales/
│   ├── db/                    # [Pro] schema Drizzle (sqlite + pg) + migrações
│   ├── pro-features/          # [Pro] budget, stateful failover, histórico, custos, licença
│   └── ui/                    # [Pro] componentes e telas do dashboard (React)
├── apps/
│   ├── desktop/               # [Pro] Tauri (src-tauri/ em Rust + front de packages/ui)
│   ├── server/                # [Pro] nuvem: Hono + Postgres (auth, cofre, gateway, licenças)
│   └── web/                   # [Pro] site: landing EN/PT + dashboard (Vite + packages/ui)
├── tooling/                   # configs compartilhadas (tsconfig, biome, regra i18n)
└── .github/                   # CI, templates de issue e PR
```

O nome `packages/pro-features` e a separação Core/Pro vêm do modelo de negócios. Onde o código
Pro vai morar (este repo público com licença comercial, ou repo privado) está em DECISIONS.md;
a estrutura acima funciona para os dois casos.

## 4. Contratos principais (`packages/core/src/contracts`)

Esboço. A fundação da Etapa 1 (issue #56) transforma isto em código.

```ts
type VirtualModelId = 'mesh-go' | 'mesh-pro' | 'kanata-3.1';
type Line = 'free' | 'frontier' | 'studio';
type Effort = 'instant' | 'balanced' | 'deep' | 'max';
type Intent = 'chat' | 'code' | 'reasoning' | 'long_context' | 'vision'
            | 'image' | 'audio' | 'video' | '3d';

interface ProviderAdapter {
  id: string;                         // 'groq', 'anthropic', 'ignis'...
  kind: 'text' | 'media';
  tier: 'free' | 'paid' | 'local';
  listModels(cred: Credential): Promise<RealModel[]>;
  chat(req: NormalizedChatRequest, cred: Credential, signal: AbortSignal):
    AsyncIterable<NormalizedChunk>;   // stream normalizado
  classifyError(err: unknown): FailureKind; // 'rate_limit' | 'no_credit' | 'timeout' | 'server' | 'auth' | 'bad_request'
  readQuota?(headers: Headers): QuotaSnapshot | undefined;
}

interface MediaProviderAdapter {
  createJob(req: MediaJobRequest, cred: Credential): Promise<{ externalId: string }>;
  pollJob(externalId: string, cred: Credential): Promise<MediaJobStatus>;
  estimateCostMicros(req: MediaJobRequest): number;
}

// Pontos de extensão que o Pro implementa. O Core usa implementações no-op.
interface RouterHooks {
  beforeAttempt?(ctx: AttemptContext): Promise<'proceed' | { block: Reason } | { downgradeTo: VirtualModelId }>; // Trava de Gastos
  onStreamFailure?(ctx: FailureContext): Promise<ResumePlan | undefined>;  // Stateful Failover
  afterRequest?(record: RequestRecord): Promise<void>;                      // Histórico/custos
}
```

`NormalizedChatRequest` usa o formato OpenAI como base, com campos extras para o que
Anthropic e Gemini têm e a OpenAI não (blocos de system, cache hints). Cada adaptador converte
de/para o seu formato nativo. Essa normalização é o que torna o Stateful Failover possível.
O roteador coloca o esforço resolvido em `effort` a cada tentativa, e o adaptador o traduz para o
controle do provedor quando o modelo tem um (DECISIONS D18). Documentos (`ContentPart` do tipo
`document`, em base64) seguem como arquivo para quem lê PDF (OpenAI, Anthropic, Gemini) e viram
texto ou um aviso curto para quem não lê, sem derrubar a requisição.

Os contratos do Motor Pro (política de dados, preços, histórico, Trava de Gastos, licença e eventos
ao vivo) ficam em `contracts/inspector.ts`; o Pro entra no servidor pela interface `ProInspector`.
Rotas e exemplos em [INSPECTOR_API.md](./INSPECTOR_API.md).

## 5. Fluxo de uma requisição de chat

```
cliente ──POST /v1/chat/completions──▶ server
  1. auth (Core local: opcional; Web: chave om-...)
  2. resolve VirtualModel + Effort
  3. intent.classify(messages)
  4. router.candidates(profile, intent, effort)  ── filtra circuito aberto / sem cota
  5. para cada candidato:
       hooks.beforeAttempt   ── Pro: pre-flight + reserva de orçamento
       adapter.chat(...)     ── stream normalizado → SSE com model = ID virtual
       falha antes do 1º token → fallback básico (próximo candidato)
       falha durante stream    → hooks.onStreamFailure (Pro) ou erro limpo (Core)
  6. hooks.afterRequest       ── Pro: grava histórico, custo, economia, liquida reserva
```

## 6. Ignis

Contrato completo em [SPEC.md seção 6.1](./SPEC.md) (vem do `CONTRATO_VALKODE.md` do Ignis, API versão 1).

- **Adaptador `providers/ignis`** (Core): estende o adaptador OpenAI-compatível com
  descoberta da porta pelo `config.json` do Ignis, checagem `GET /motor/versao` (`api == 1`),
  leitura dos campos `ignis.*` de `/v1/models`, mapeamento dos erros próprios
  (`ocupado`, `motor_sem_resposta`, `ignis_pausado`, `sem_motor`, `sem_modelo`) para `FailureKind`,
  e `readQuota` substituído por um "estado" (fase, modelo carregado, contexto).
- **Desktop Pro: Ignis embutido e invisível** (decisão D13). O app `apps/desktop` empacota o
  binário `ignis-cli` de uma tag fixada do Ignis (compilado no CI do OpenMesh a partir do repo do
  Ignis) como sidecar do Tauri e roda `ignis-cli servir` em modo embutido: pasta de dados dentro
  da pasta do OpenMesh, porta livre informada numa linha JSON no stdout, sem bandeja, sem
  atualizador próprio, encerrando junto com o OpenMesh. O OpenMesh atualiza o Ignis trocando o
  binário nas próprias atualizações. Os motores llama.cpp continuam sendo baixados pelo Ignis
  sob demanda (etapa "preparando o motor local" no primeiro uso do OpenMesh).
  O que o Ignis ainda precisa ganhar para isso está em
  [docs/ignis/PROMPT_IGNIS_EMBUTIDO.md](./ignis/PROMPT_IGNIS_EMBUTIDO.md) (Etapa 2, issue #59).
- **Hardware:** não reimplementar detecção de placa. Ler do Ignis (`/motor/estado`,
  `/motor/relatorio`) e mostrar no Inspetor. CPU% é medido pelo próprio Desktop.
- **macOS:** sem Ignis por enquanto; a linha local usa o adaptador Ollama.

## 7. Esquema de dados

Um modelo lógico, dois dialetos (SQLite no Desktop/CLI Pro, Postgres na nuvem). Colunas
`user_id` só existem/são obrigatórias na nuvem; no Desktop há um usuário implícito.
Os Modelos Virtuais e o catálogo de provedores ficam **no código**, não no banco.

| Tabela | Colunas principais | Notas |
|---|---|---|
| `users` | id, email, locale, created_at | Só nuvem |
| `licenses` | id, user_id, license_key_hash, plan, source (`purchase`/`bundle`), issued_at, revoked_at | |
| `license_activations` | id, license_id, device_fingerprint, activated_at, last_seen_at | |
| `api_keys` | id, user_id, prefix, key_hash, label, last_used_at, revoked_at | Chaves unificadas `om-...`; só o hash é guardado |
| `provider_credentials` | id, user_id, provider, label, tier, base_url, secret_ciphertext, secret_ref, enabled, created_at | `secret_ciphertext` (nuvem, AES-256-GCM) **ou** `secret_ref` (Desktop, referência ao cofre do SO) |
| `routing_profiles` | id, user_id, virtual_model_id, name, default_effort, mode (`auto`/`priority`/`direct`), locked_model, is_default | |
| `routing_candidates` | id, profile_id, priority, credential_id, real_model, intents (json), efforts (json), enabled | Ordem e especialidade por intenção/esforço |
| `quota_state` | credential_id, window (`minute`/`day`), limit_requests, remaining_requests, limit_tokens, remaining_tokens, reset_at, circuit_state, circuit_opened_at, updated_at | Atualizado a partir de headers |
| `requests` | id, user_id, created_at, client (`cli`/`app`/`api`), virtual_model_id, effort, intent, final_provider, final_model, status, tokens_in, tokens_out, latency_ms, attempts_count, cost_micros, saved_micros, budget_action | Uma linha por requisição do cliente |
| `request_attempts` | id, request_id, seq, provider, model, outcome, http_status, failure_kind, latency_ms, tokens_in, tokens_out, cost_micros | Uma linha por tentativa (fallbacks visíveis) |
| `failover_checkpoints` | id, request_id, from_provider, to_provider, normalized_state (json), partial_output, created_at | Stateful Failover; retenção curta |
| `price_table` | id, provider, model, unit (`1m_in`/`1m_out`/`video_second`/`asset_3d`/`image`/`audio_second`), price_micros, effective_from, source_url | Fonte e data obrigatórias |
| `fx_rates` | currency, rate_to_usd, fetched_at | Para exibir/limitar em BRL |
| `budgets` | id, user_id, scope (`global`/`provider`/`virtual_model`/`request`), scope_ref, period (`day`/`month`/`request`), limit_micros, currency, action (`hard_stop`/`downgrade`), alert_thresholds (json, padrão [50,80,100]), enabled | |
| `budget_reservations` | id, budget_id, request_id, reserved_micros, status (`open`/`settled`/`released`), created_at | Evita estouro por concorrência |
| `budget_events` | id, budget_id, request_id, kind (`alert_50`/`alert_80`/`alert_100`/`blocked`/`downgraded`), created_at | |
| `media_jobs` | id, request_id, provider, external_id, kind (`3d`/`video`/`image`/`audio`), status, params (json), result_url, cost_micros, created_at, updated_at | Kanata 3.1 |
| `settings` | user_id, key, value | locale, modo de visualização etc. |

Índices mínimos: `requests(user_id, created_at)`, `request_attempts(request_id)`,
`budget_reservations(budget_id, status)`, `media_jobs(status)`.

## 8. Segurança

- Nuvem: chave mestra fora do banco (variável de ambiente / KMS), AES-256-GCM com nonce por
  registro, descriptografia só em memória durante a requisição.
- Desktop: segredos no cofre do SO via Tauri; o banco guarda só a referência.
- Core: `.env` local, documentado como responsabilidade do usuário.
- Logs: redator obrigatório para headers `Authorization`, `x-api-key` e campos `*key*`.
- Licença: chave pública Ed25519 embutida no app; nunca a privada.
