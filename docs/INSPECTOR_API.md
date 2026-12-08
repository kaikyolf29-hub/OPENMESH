# API do Inspetor e contratos do Motor Pro

Contrato da issue #58 (F2-07). Os tipos estão em
[`packages/core/src/contracts/inspector.ts`](../packages/core/src/contracts/inspector.ts) e as rotas
devolvem exatamente esses formatos em JSON. O dashboard (Desktop e Web) e a CLI montam as telas em
cima disto.

Regras gerais:

- Base: o servidor local (`om serve` ou o sidecar do Desktop), porta padrão **11471**.
- Autenticação: a mesma das rotas `/v1/*` (`Authorization: Bearer <chave>` ou `x-api-key`), quando
  `server.apiKeyEnv` está configurado.
- Dinheiro sempre em **micros inteiros** (1 USD = 1.000.000). Datas em **epoch ms**.
- Listas vêm em `{ "data": [...] }`.
- Erros: `{ "error": { "message": "<texto do i18n>", "type": "...", "code": "...", "param": null } }`.
  Códigos próprios destas rotas:

| HTTP | `code` | Quando |
|---|---|---|
| 404 | `pro_unavailable` | Servidor só com o Core (sem o pacote Pro) |
| 402 | `pro_required` | Pro instalado, licença não ativa (histórico e Trava) |
| 400 | `invalid_query` / `invalid_body` | Parâmetro ou corpo inválido (`param` aponta o campo) |
| 400 | `license_invalid` | Chave de licença recusada pelo servidor ou assinatura inválida |
| 409 | `license_revoked` / `activation_limit` | Licença revogada ou sem ativações livres |
| 502 | `license_unreachable` | Servidor de licenças fora do ar na ativação |

## `GET /openmesh/status`

Saúde de cada credencial configurada. Funciona no Core (sem Pro).

```json
{
  "name": "OpenMesh",
  "version": "0.3.0",
  "uptimeMs": 81234,
  "pro": true,
  "privacy": { "noTraining": false },
  "providers": [
    {
      "id": "groq-main",
      "provider": "groq",
      "tier": "free",
      "health": "online",
      "circuit": { "state": "closed", "consecutiveFailures": 0 },
      "latencyMs": 412,
      "quotaExhausted": false,
      "quota": { "requestsLimit": 1000, "requestsRemaining": 987, "resetAt": 1796403600000, "window": "day" },
      "dataPolicy": { "training": "no", "prototypeOnly": false, "termsUrl": "https://console.groq.com/docs/your-data" }
    },
    {
      "id": "openai",
      "provider": "openai",
      "tier": "paid",
      "health": "no_credit",
      "circuit": { "state": "open", "consecutiveFailures": 1, "openUntil": 1796400000000, "lastFailure": "no_credit" },
      "quotaExhausted": false
    }
  ]
}
```

`health`: `online` (circuito fechado), `rate_limited` (sem cota até a janela virar), `no_credit`
(chave paga sem saldo), `offline` (circuito aberto por outro motivo) e `unknown` (teste de
meia-abertura em andamento). Os campos `quotaExhausted` e `circuit` são os mesmos que o sidecar do
Desktop já publica no stdout.

## `GET /openmesh/providers/models?id=<credential-id>`

Lista os modelos da credencial configurada usando o endereço e a autenticação do adaptador. O retorno é `{ "data": ["id-do-modelo", ...] }` ou uma lista vazia. Provedores com catálogo fixo retornam os modelos suportados. Uma credencial desconhecida retorna HTTP 404. Se o catálogo estiver indisponível, a resposta é HTTP 502 e omite detalhes privados do provedor.

## `GET /openmesh/providers`

Catálogo de provedores que o Core conhece, com a **política de dados** de cada um. É daqui que o
catálogo tira o aviso "treina com os dados", "só protótipo" e o link dos termos.

```json
{
  "data": [
    {
      "id": "deepseek",
      "tier": "paid",
      "baseUrl": "https://api.deepseek.com",
      "suggestedModels": ["deepseek-chat"],
      "dataPolicy": { "training": "depends", "prototypeOnly": false, "termsUrl": "https://..." }
    },
    {
      "id": "cloudflare-workers-ai",
      "tier": "free",
      "needsBaseUrl": true,
      "suggestedModels": ["@cf/meta/llama-3.1-8b-instruct"],
      "dataPolicy": { "training": "no", "prototypeOnly": false, "termsUrl": "https://..." }
    },
    { "id": "openai-compatible", "tier": "paid", "suggestedModels": [] }
  ]
}
```

`training`: `yes`, `no` ou `depends` (depende do modelo, do plano ou de um ajuste da conta). Sem
`dataPolicy` = desconhecida (adaptador genérico).

**Config ligada a isto:**

- `privacy.noTraining` (padrão `false`): quando `true`, o roteador tira do plano todo candidato cuja
  política não seja `training: "no"`. Política desconhecida também sai. Locais (Ignis, Ollama)
  ficam.
- `credentials[].dataPolicy` (opcional): sobrepõe a política do preset para aquela credencial. É
  como um provedor próprio (`openai-compatible`) entra no filtro, ou como a pessoa declara que
  desligou o treino na conta dela (ex.: OpenRouter).

## `GET /openmesh/events` (SSE)

Stream de eventos ao vivo para o dashboard. Cada evento sai como `event: <type>` com o objeto JSON
em `data`. Um comentário `: ping` a cada 15 s mantém a conexão aberta.

```
event: status
data: {"type":"status","status":{...mesmo formato de /openmesh/status...}}

event: request.start
data: {"type":"request.start","at":1796400000000,"requestId":"9f0c...","virtualModel":"mesh-pro","effort":"balanced","intent":"code","provider":"anthropic","model":"claude-sonnet-5"}

event: request.switch
data: {"type":"request.switch","at":1796400001200,"requestId":"9f0c...","provider":"openai","model":"gpt-5.2"}

event: request.end
data: {"type":"request.end","at":1796400003000,"record":{"requestId":"9f0c...","status":"ok","finalProvider":"openai","finalModel":"gpt-5.2","costMicros":4210,"savedMicros":0,"attempts":[...],...}}

event: budget.alert
data: {"type":"budget.alert","at":1796400003001,"budgetId":"daily-total","threshold":80,"spentMicros":4100000,"limitMicros":5000000,"currency":"USD"}

event: budget.action
data: {"type":"budget.action","at":1796400004000,"budgetId":"daily-total","requestId":"a71b...","action":"downgraded"}

event: license
data: {"type":"license","at":1796400005000,"license":{"state":"active","plan":"pro"}}
```

- `status` chega primeiro em toda conexão e de novo quando a saúde de um provedor muda.
- `request.*` e `status` existem no Core; `budget.*` e `license` só com o Pro.
- O Modo Transparente usa `request.start`/`request.switch` para mostrar o modelo real ao vivo.

## `GET /openmesh/usage` (Pro)

Histórico paginado, do mais novo para o mais antigo.

Parâmetros: `cursor`, `limit` (1 a 200, padrão 50), `from` e `to` (epoch ms, `from` inclusivo, `to`
exclusivo), `virtualModel`, `provider` (provedor final) e `status` (`ok`, `failed`, `blocked`,
`cancelled`).

```json
{
  "data": [
    {
      "requestId": "9f0c...",
      "createdAt": 1796400000000,
      "client": "api",
      "virtualModel": "mesh-pro",
      "effort": "balanced",
      "intent": "code",
      "status": "ok",
      "finalProvider": "openai",
      "finalModel": "gpt-5.2",
      "tokensIn": 1200,
      "tokensOut": 350,
      "latencyMs": 2950,
      "attemptsCount": 2,
      "costMicros": 4210,
      "savedMicros": 0,
      "attempts": [
        { "seq": 1, "provider": "anthropic", "model": "claude-sonnet-5", "outcome": "rate_limit", "httpStatus": 429, "latencyMs": 180, "tokensIn": 0, "tokensOut": 0, "costMicros": 0 },
        { "seq": 2, "provider": "openai", "model": "gpt-5.2", "outcome": "ok", "latencyMs": 2700, "tokensIn": 1200, "tokensOut": 350, "costMicros": 4210 }
      ]
    }
  ],
  "nextCursor": "MTc5NjQwMDAwMDAwMDo5ZjBj"
}
```

Sem `nextCursor` = última página. O cursor é opaco.

## `GET /openmesh/usage/summary` (Pro)

Agregados de custo e economia. Parâmetros: `groupBy` (`day`, `month`, `provider`,
`virtual_model`, obrigatório), `from`, `to` e `tzOffsetMinutes` (minutos a leste de UTC para cortar
dias e meses; Brasília = `-180`; padrão 0).

```json
{
  "groupBy": "day",
  "totals": { "requests": 42, "failed": 1, "tokensIn": 51000, "tokensOut": 12000, "costMicros": 183000, "savedMicros": 95000 },
  "groups": [
    { "key": "2026-12-03", "requests": 30, "failed": 1, "tokensIn": 40000, "tokensOut": 9000, "costMicros": 150000, "savedMicros": 70000 },
    { "key": "2026-12-04", "requests": 12, "failed": 0, "tokensIn": 11000, "tokensOut": 3000, "costMicros": 33000, "savedMicros": 25000 }
  ],
  "fx": { "usdToBrl": 5.42, "fetchedAt": 1796390000000 }
}
```

Com `groupBy=provider`, tokens e custo contam por tentativa: um pedido que trocou de provedor no meio
aparece em cada provedor que usou, com o que cada um cobrou (como na Trava por provedor). O grupo
`none` junta os pedidos que não chegaram a nenhum provedor (bloqueados). `totals` sempre conta cada
pedido uma vez.

`savedMicros` é o valor economizado: quanto os mesmos tokens custariam no modelo pago de referência,
contado só nas respostas da linha grátis e local. `fx` some quando nenhuma cotação pôde ser lida.

## `GET /openmesh/budgets` e `PUT /openmesh/budgets` (Pro)

Trava de Gastos. O `GET` devolve as regras com o gasto do período; o `PUT` troca **todas** as regras
de uma vez (`{ "data": [BudgetRule, ...] }`) e devolve o mesmo formato do `GET`. Regra inválida =
400 sem mudar nada.

```json
{
  "data": [
    {
      "id": "daily-total",
      "scope": "global",
      "period": "day",
      "limitMicros": 5000000,
      "currency": "USD",
      "action": "downgrade",
      "alertThresholds": [50, 80, 100],
      "enabled": true,
      "periodStart": 1796356800000,
      "spentMicros": 4100000,
      "reservedMicros": 20000,
      "alerted": [50, 80]
    },
    {
      "id": "per-request",
      "scope": "request",
      "period": "request",
      "limitMicros": 2000000,
      "currency": "BRL",
      "action": "hard_stop",
      "alertThresholds": [50, 80, 100],
      "enabled": true,
      "spentMicros": 0,
      "reservedMicros": 0,
      "alerted": []
    }
  ]
}
```

Regras de validação:

- `id`: letras, números, `.`, `_`, `-`, único na lista.
- `scope`: `global`, `provider` (com `scopeRef` = id do provedor, ex. `openai`), `virtual_model`
  (com `scopeRef` = `mesh-go`, `mesh-pro` ou `kanata-3.1`) ou `request`.
- `period`: `day` ou `month`; o escopo `request` usa só `request`.
- `limitMicros`: inteiro maior que 0, na moeda da regra (`USD` ou `BRL`; BRL converte pelo câmbio
  em cache).
- `action`: `hard_stop` (bloqueia com a mensagem "Budget limit reached. Request blocked for safety.")
  ou `downgrade` (responde pelo Mesh Go).
- `alertThresholds`: inteiros de 1 a 100, padrão `[50, 80, 100]`; cada um alerta uma vez por período.
- Dias e meses seguem o fuso da máquina onde o servidor roda.

## `GET /openmesh/license` e `POST /openmesh/license` (Pro)

```json
{ "state": "active", "plan": "pro", "licenseId": "lic_01J...", "activatedAt": 1796300000000, "checkedAt": 1796390000000 }
```

`POST` com `{ "key": "<LICENSE_KEY>" }` ativa a licença (online, uma vez) e devolve o mesmo formato.
Depois disso o Pro funciona sem rede. Estados: `inactive`, `active`, `invalid` (adulterada, de outro
aparelho ou outra chave), `revoked` e `expired`. A revogação vale na próxima checagem online.
