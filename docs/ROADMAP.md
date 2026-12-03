# OpenMesh — Roadmap e plano de execução

Plano em fases para construir o que está em [SPEC.md](./SPEC.md), com a arquitetura de
[ARCHITECTURE.md](./ARCHITECTURE.md). As regras de trabalho entre Codex e Claude estão em
[AGENTS.md](../AGENTS.md).

**Onde fica o status:** cada tarefa abaixo é uma issue no GitHub, com milestone da fase e
label do agente indicado. **O status vivo (quem pegou, em andamento, feito) fica só nas
issues**, nunca neste arquivo, para os dois agentes não entrarem em conflito editando o
mesmo documento. Este arquivo muda apenas quando o plano muda.

## Como ler

- **Agente indicado:** `Codex`, `Claude` ou `Qualquer`. É uma sugestão de melhor encaixe, não
  uma trava. Qualquer agente pode pegar uma tarefa livre se a fila dele estiver vazia.
  - **Codex** fica com o que precisa da máquina do Kaiky e de ferramentas locais: Ignis e
    hardware real (GPU NVIDIA/AMD), Tauri e instaladores, assinatura de código, testes com
    chaves reais, e as telas de UI (onde ele usa plugins/skills de design).
  - **Claude** fica com o núcleo lógico e o que é verificável por testes na nuvem: contratos,
    roteador, resiliência, normalização entre provedores, Trava de Gastos, Stateful Failover,
    banco, servidor da nuvem, testes E2E e revisão.
- **Depende de:** só comece quando essas issues estiverem fechadas (ou o contrato delas já
  estiver na `main`).
- Uma tarefa = um PR.

## Caminho crítico e paralelismo

```
F0-01 ─┬─ F0-02 (CI)
       ├─ F0-03 (i18n) ───────────────┬─ F3-01 (UI base, Codex) ─┬─ F3-*  ─ F4-01 (Tauri) ─ F4-*
       └─ F0-04 (contratos) ─┬─ F0-05 │                          └─ F5-06 (landing)
                             ├─ F1-02, F1-06, F1-07 ─ F1-08 (router) ─ F1-11 (E2E)
                             ├─ F1-03, F1-05 (Codex: adaptadores grátis + Ignis)
                             ├─ F1-04 (Claude: OpenAI/Anthropic/Gemini)
                             └─ F2-01 (db) ─ F2-02..F2-07 ─ F5-* ─ F6-*
```

**Primeira rodada sugerida** (depois que F0-01 entrar na main):

| Claude | Codex |
|---|---|
| F0-02 CI, F0-03 i18n, F0-04 contratos | F0-05 config (assim que F0-04 entrar) |
| F1-02 esforço, F1-06 resiliência, F1-04 adaptadores pagos | F1-03 adaptadores gratuitos, F1-05 Ollama + Ignis |
| F1-08 router, F1-11 E2E | F1-09 CLI, F3-01 design system |

**Bloqueios por decisão** (ver [DECISIONS.md](./DECISIONS.md)): F5-04 precisa do provedor de
pagamento (D4); F5-07 precisa da infra (D5). O contrato do Ignis está em SPEC.md seção 6.1, e o
Ignis embutido (F4-04) espera as mudanças no próprio Ignis (F4-08), pedidas pelo prompt em
[docs/ignis/PROMPT_IGNIS_EMBUTIDO.md](./ignis/PROMPT_IGNIS_EMBUTIDO.md).


## F0 — Fundação

_Core._ Monorepo, CI, i18n, contratos e config. Base para todo o trabalho paralelo. F0-01 vem antes de tudo; depois F0-02 a F0-05 podem rodar em paralelo.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F0-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/1) | **Scaffold do monorepo**. pnpm workspaces + Turborepo, tsconfig base strict, Biome, Vitest. Pacotes vazios com package.json e index: core, cli, i18n, db, pro-features, ui. Apps vazios: desktop, server, web. Scripts raiz: lint, typecheck, test, build. | Claude | — | `pnpm install && pnpm lint && pnpm typecheck && pnpm test && pnpm build` passam no repo limpo; estrutura igual a ARCHITECTURE.md seção 3. |
| [F0-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/2) | **CI no GitHub Actions**. Workflow em PR e push na main: install com cache, lint, typecheck, test, build (Turborepo só nos pacotes afetados). | Claude | [F0-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/1) | PR de teste mostra os checks; falha de lint ou teste deixa o PR vermelho. |
| [F0-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/3) | **Pacote i18n + regra contra texto fixo**. `packages/i18n/locales/en.json` e `pt.json` com namespaces por pacote. Função `t()` tipada a partir do en.json. Teste de paridade de chaves EN/PT. Regra de lint que acusa string literal visível ao usuário fora dos locales (UI e mensagens de CLI/erro). Inclui nomes e descrições dos 4 níveis de esforço. | Claude | [F0-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/1) | Chave faltando em pt.json quebra o teste; string fixa em componente/CLI quebra o lint; `t('effort.deep.label')` retorna Deep/Profundo. |
| [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | **Contratos do Core + registro de modelos virtuais**. Implementar `packages/core/src/contracts` conforme ARCHITECTURE.md seção 4: VirtualModelId, Line, Effort, Intent, ProviderAdapter, MediaProviderAdapter, Normalized*, FailureKind, QuotaSnapshot, RouterHooks (no-op padrão). Registro dos 3 modelos virtuais com IDs e nomes exatos. | Claude | [F0-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/1) | Tipos exportados e documentados; teste garante IDs `modal-m1.0-pro`, `titan-t1-ultra`, `studio-v1-max` e esforços `instant/balanced/deep/max`. |
| [F0-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/5) | **Schema de configuração e loader**. Schema Zod para `openmesh.config.json\|yaml` (provedores, credenciais via env, perfis de roteamento, esforço padrão, idioma, flag de variantes com sufixo). Loader que mescla arquivo + `.env` + variáveis de ambiente. Gerar `openmesh.config.example.json`. | Qualquer | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Config inválida gera erro legível (via i18n) com o caminho do campo; exemplo carrega sem erro. |

## F1 — Core MVP (open source)

_Core._ Servidor local compatível com OpenAI, adaptadores, fallback básico e CLI `om`. Ao fim: `npx openmesh serve` funciona com provedores gratuitos e Ignis manual.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F1-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/6) | **Servidor Hono compatível com OpenAI**. `GET /v1/models` (com `openmesh.line` e `openmesh.efforts`, variantes com sufixo opcionais), `POST /v1/chat/completions` com e sem stream SSE, formato de erro OpenAI com mensagens do i18n. `model` da resposta sempre é o ID virtual. | Claude | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4), [F0-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/5) | SDK oficial da OpenAI (Node e Python) conversa com o servidor usando um adaptador mock, com e sem stream. |
| [F1-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/7) | **Resolução do nível de esforço**. Precedência: header `X-OpenMesh-Effort` > `reasoning_effort` (low/medium/high mapeados) > sufixo `:effort` no modelo > padrão do perfil. | Claude | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Testes de tabela cobrindo cada fonte e conflito entre fontes. |
| [F1-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/8) | **Adaptador OpenAI-compatível + presets gratuitos**. Adaptador base para APIs no formato OpenAI. Presets para NVIDIA NIM, Groq, GitHub Models, OpenCode e Google AI Studio (endpoint compatível, se existir). Confirmar URLs, modelos e limites gratuitos atuais na documentação oficial de cada um e registrar a fonte no código. Leitura de headers de rate limit para `readQuota`. | Codex | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Teste com servidor mock por preset; teste manual opcional com chaves reais documentado no PR. |
| [F1-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/9) | **Adaptadores OpenAI, Anthropic e Gemini**. Conversão bidirecional entre o formato normalizado e o nativo de cada provedor: system prompt, mensagens multimodais, tool calls/resultados, streaming. `classifyError` mapeando 429, 402/403 sem crédito, 5xx e timeout. | Claude | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Fixtures de request/response gravadas por provedor; ida e volta preserva mensagens e tool calls. |
| [F1-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/10) | **Adaptadores Ignis e Ollama**. Adaptador Ignis estendendo o OpenAI-compatível, seguindo SPEC.md seção 6.1 (contrato `CONTRATO_VALKODE.md`, API 1): descobrir a porta no `config.json` do Ignis (Linux, Flatpak, Windows) com fallback 11470 e URL manual; saúde por `GET /motor/versao` exigindo `api == 1`; listar modelos de `/v1/models` ignorando `ignis.embeddings` e `ignis.tipo` voz/transcricao; preferir o modelo `carregado`; recusar conversa maior que `contexto_carregado`; mapear 409 ocupado, 502 motor_sem_resposta, 503 ignis_pausado/sem_motor/sem_modelo, 404 e 499 para FailureKind; repassar `reasoning_content`; `enable_thinking: false` no esforço instant; cancelar fechando a conexão. Adaptador Ollama simples para macOS e para quem não usa o Ignis. | Qualquer | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Testes contra um servidor mock que imita o contrato do Ignis (inclusive cada erro); teste manual na máquina do Kaiky com o Ignis 0.3.x aberto, descrito no PR. |
| [F1-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/11) | **Resiliência: retry, circuit breaker e cotas**. Retry com backoff exponencial + jitter respeitando `Retry-After`; circuit breaker por credencial (fechado/aberto/meio-aberto); quota tracker RPM/TPM/diário alimentado por `readQuota`; fila com limite de concorrência por credencial. | Claude | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Testes com relógio falso cobrindo abertura, meia-abertura e fechamento do circuito e respeito ao Retry-After. |
| [F1-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/12) | **Classificador de intenção heurístico**. Classifica mensagens em chat/code/reasoning/long_context/vision/image/audio/video/3d por heurística (tamanho de contexto, blocos de código, anexos, palavras-chave EN/PT). Interface pronta para trocar por classificador no Ignis depois. | Qualquer | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Tabela de ao menos 40 prompts EN/PT com intenção esperada, acerto mínimo de 90%. |
| [F1-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/13) | **Router com fallback básico e modo direto**. Monta candidatos a partir do perfil (prioridade + intenções + esforços), filtra circuito aberto/sem cota, chama hooks (no-op no Core), faz fallback antes do primeiro token, suporta modo direto (modelo travado) e Ignis como fallback offline. | Claude | [F1-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/7), [F1-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/11), [F1-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/12) | Cenário com 3 candidatos onde o 1º dá 429 e o 2º dá 503 termina no 3º, sem mudar o `model` na resposta. |
| [F1-09](https://github.com/kaikyolf29-hub/OPENMESH/issues/14) | **CLI `openmesh` / `om`**. Comandos: serve, models, status, logs, config --lang en\|pt, config set/get, --about. Todas as mensagens via i18n. Detecção opcional de idioma na primeira execução. | Codex | [F1-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/6), [F0-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/3) | `om --help` em EN por padrão e em PT após `om config --lang pt`; `om serve` sobe o servidor. |
| [F1-10](https://github.com/kaikyolf29-hub/OPENMESH/issues/15) | **Logging estruturado com redator de segredos**. Logger JSON/pretty com níveis; redator obrigatório para Authorization, x-api-key e campos que contenham `key`/`secret`/`token`. | Qualquer | [F0-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/1) | Teste prova que nenhuma chave aparece em log, nem em erro de provedor repassado. |
| [F1-11](https://github.com/kaikyolf29-hub/OPENMESH/issues/16) | **E2E do Core**. Teste ponta a ponta: SDK OpenAI → `om serve` → provedores mock com 429/503/stream → fallback → resposta com ID virtual. | Claude | [F1-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/13), [F1-09](https://github.com/kaikyolf29-hub/OPENMESH/issues/14) | Roda no CI em menos de 2 minutos. |
| [F1-12](https://github.com/kaikyolf29-hub/OPENMESH/issues/17) | **README EN/PT e publicação npm**. README em inglês com versão PT (`README.pt-BR.md`), guia de configuração, exemplos com clientes populares, menção discreta ao ecossistema. Pipeline de publicação npm (dry-run até o lançamento). | Qualquer | [F1-09](https://github.com/kaikyolf29-hub/OPENMESH/issues/14) | `npm pack` gera pacote instalável; `npx` do tarball sobe o servidor. |

## F2 — Motor Pro

_Pro._ Histórico persistente, custos, Trava de Gastos, Stateful Failover e licença. Tudo em `packages/db` e `packages/pro-features`, plugado pelos hooks do Core.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F2-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/18) | **Pacote db: schema Drizzle SQLite + Postgres**. Implementar as tabelas de ARCHITECTURE.md seção 7 nos dois dialetos, com migrações e índices. Dinheiro em micros inteiros. | Claude | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Migrações sobem em SQLite e Postgres (Postgres via container no CI); teste garante que os dois schemas têm as mesmas colunas. |
| [F2-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/19) | **Histórico persistente e contagem de tokens**. Hook `afterRequest` grava `requests` e `request_attempts` com tentativas, fallbacks, motivo, tokens e latência. | Claude | [F2-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/18), [F1-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/13) | Requisição com 1 fallback gera 1 linha em requests e 2 em request_attempts. |
| [F2-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/20) | **Tabela de preços, custo, economia e câmbio**. Seed de preços por modelo e por unidade de mídia com `source_url` e `effective_from` (confirmar preços atuais nas páginas oficiais). Calculadora de custo real e de valor economizado (vs. modelo pago de referência configurável). Câmbio USD/BRL com cache. | Qualquer | [F2-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/18) | Testes de cálculo com casos de tokens, segundos de vídeo e ativo 3D. |
| [F2-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/21) | **Trava de Gastos (Hard Spending Cap)**. Hook `beforeAttempt`: estimativa pre-flight, reservas para concorrência, limites global/provedor/linha/requisição em dia/mês, ação hard stop ou downgrade para Modal M1.0 Pro, eventos de alerta 50/80/100% expostos para UI e CLI. | Claude | [F2-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/20) | 10 requisições concorrentes nunca ultrapassam o teto; downgrade responde pelo Modal M1.0 Pro; alertas disparam uma vez por limiar e período. |
| [F2-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/22) | **Stateful Failover**. Hook `onStreamFailure`: checkpoint do estado normalizado + saída parcial já entregue + tool state; retomada no próximo provedor (inclusive entre OpenAI/Anthropic/Gemini) continuando o mesmo stream SSE do cliente. | Claude | [F1-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/9), [F1-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/13) | Stream que cai no meio continua no outro provedor sem o cliente perceber troca de modelo; teste com tool call pendente. |
| [F2-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/23) | **Licença Pro: emissão e validação offline**. Formato de licença assinado com Ed25519 (JWT EdDSA), emissão no servidor, ativação única online, cache local criptografado, validação offline. Gating: hooks Pro só são registrados com licença válida. | Qualquer | [F0-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/4) | Sem rede após ativação o Pro continua ativo; licença adulterada é recusada. |
| [F2-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/24) | **API do Inspetor**. `GET /openmesh/status` (provedores, saúde, latência, circuito, cotas) e `GET /openmesh/usage` (histórico paginado, agregados de custo/economia por dia/mês/provedor). Stream de eventos ao vivo (SSE) para o dashboard. | Qualquer | [F2-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/19) | Contrato documentado com exemplos; testes de paginação e agregação. |

## F3 — Dashboard UI

_Pro._ Telas compartilhadas por Desktop e Web em `packages/ui`, bilíngues desde o início.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25) | **Design system e base da UI bilíngue**. `packages/ui`: tokens, tema claro/escuro, componentes base, layout do dashboard, i18next ligado aos locales com seletor EN/PT que troca sem recarregar estado. | Codex | [F0-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/3) | Storybook (ou página de exemplos) com componentes nos dois idiomas e temas. |
| [F3-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/26) | **Visão geral, status ao vivo e Modo Transparente**. Tela inicial: modelo virtual + esforço ativos, status dos provedores, alternância entre Modo Unificado e Modo Transparente (provedor/modelo real ao vivo, cotas). | Codex | [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25), [F2-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/24) | Alternar o modo mostra/esconde o modelo real em tempo real com dados do Inspetor. |
| [F3-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/27) | **Provedores, chaves e perfis de roteamento**. CRUD de credenciais (sem nunca exibir a chave depois de salva), editor de perfis: ordem de prioridade, especialidade por intenção/esforço, modo direto. | Codex | [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25) | Fluxo completo com API mock; nenhuma chave aparece no DOM após salvar. |
| [F3-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/28) | **Histórico e custos**. Tabela de execuções com filtros e detalhe de tentativas; gráficos de gasto vs. economia por dia/mês/provedor em USD/BRL. | Codex | [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25), [F2-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/24) | Dados de exemplo renderizam em EN e PT com formatação de moeda e data por locale. |
| [F3-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/29) | **Tela da Trava de Gastos**. Configuração de limites, ação ao atingir o teto e visualização de alertas e consumo atual. | Codex | [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25), [F2-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/21) | Criar e editar limites com validação; alertas 50/80/100 aparecem. |
| [F3-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/30) | **E2E da UI e auditoria i18n**. Playwright cobrindo as telas nos dois idiomas; verificação automática de chaves faltando e strings fixas. | Claude | [F3-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/26), [F3-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/27), [F3-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/28), [F3-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/29) | Suite roda no CI. |

## F4 — Desktop Pro

_Pro._ App Tauri com Core como sidecar, cofre do SO, Ignis embutido com detecção de hardware e instaladores assinados.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F4-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/31) | **Shell Tauri 2**. `apps/desktop` com Tauri 2 carregando `packages/ui`, janela, bandeja, menu, seletor de idioma persistido. | Codex | [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25) | Build de desenvolvimento roda em Windows, macOS e Linux. |
| [F4-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/32) | **Core como sidecar**. Empacotar o servidor do Core como binário único por plataforma, iniciado/parado/monitorado pelo Tauri, porta configurável. | Codex | [F1-09](https://github.com/kaikyolf29-hub/OPENMESH/issues/14), [F4-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/31) | Fechar o app encerra o sidecar; travamento do sidecar é reiniciado e logado. |
| [F4-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/33) | **Cofre do SO para chaves**. Guardar segredos no Keychain/Credential Manager/Secret Service; o banco guarda só `secret_ref`. | Codex | [F4-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/31), [F2-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/18) | Nenhum segredo em texto puro no disco (verificado por busca no diretório de dados). |
| [F4-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/34) | **Ignis embutido e invisível no Desktop**. Conforme ARCHITECTURE.md seção 6: compilar o `ignis-cli` de uma tag fixada do Ignis no CI do OpenMesh, empacotar como sidecar do Tauri e rodar `ignis-cli servir` em modo embutido (pasta de dados do OpenMesh, porta livre lida da linha JSON do stdout, sem bandeja nem atualizador, encerra junto com o app). Primeiro uso: etapa 'preparando o motor local' chamando `/motor/preparar`. Mostrar fase, placa e motor lidos do Ignis. Não reimplementar detecção de placa. No macOS, esconder e usar Ollama. | Codex | [F4-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/32), [F4-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/55) | Numa máquina limpa, a pessoa instala só o OpenMesh e conversa com o Modal M1.0 Pro rodando no Ignis sem ver nenhuma janela do Ignis; fechar o OpenMesh libera a placa. Testado na máquina real do Kaiky. |
| [F4-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/35) | **Métricas do Ignis no Inspetor**. Ler `GET /motor/estado` do Ignis (fase, VRAM total/livre, RAM, motor, modelo carregado, tokens/s de leitura e geração) e medir CPU% pelo próprio Desktop (o Ignis não informa CPU). Mostrar no Modo Transparente. | Codex | [F4-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/34) | Gráfico ao vivo de VRAM/RAM/CPU e tokens/s durante uma geração local no Ignis. |
| [F4-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/36) | **Ativação de licença no Desktop**. Tela de ativação, armazenamento seguro, modo offline, mensagens via i18n. | Qualquer | [F2-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/23), [F4-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/31) | Ativar uma vez e usar desconectado; revogação respeitada quando online. |
| [F4-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/37) | **Instaladores assinados e auto-update**. Pipeline de release gerando .exe, .dmg, .AppImage e .deb assinados, com auto-update do Tauri. | Codex | [F4-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/32) | Instalar versão N e atualizar para N+1 automaticamente nas três plataformas. |
| [F4-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/55) | **Modo embutido no Ignis (feito no repo do Ignis)**. Mudanças no repositório do Ignis para ele rodar invisível dentro do OpenMesh: flags de modo embutido no `ignis-cli servir`, porta livre informada no stdout, encerrar com o processo pai, ver modelos do Ignis instalado, CPU% e VRAM ao vivo em `/motor/estado`, e voz com licença comercial + `somente_uso_comercial`. O Kaiky passa o prompt pronto em `docs/ignis/PROMPT_IGNIS_EMBUTIDO.md` para o chat do Ignis. Aqui só se acompanha e se confere o contrato novo. | Qualquer | — | Versão do Ignis publicada com o modo embutido e o `CONTRATO_VALKODE.md` atualizado; SPEC.md seção 6.1 do OpenMesh atualizada com a tag usada. |

## F5 — Web Pro

_Pro._ Conta, cofre AES-256-GCM, chave unificada `om-...`, gateway na nuvem, checkout de licenças e landing page.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F5-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/38) | **apps/server: Hono + Postgres + auth**. Servidor da nuvem com Better Auth (e-mail + OAuth), sessões, usuários, migrações Postgres. | Claude | [F2-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/18) | Cadastro, login e logout com testes de integração. |
| [F5-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/39) | **Cofre de chaves AES-256-GCM**. Criptografia em repouso com chave mestra fora do banco, nonce por registro, descriptografia só em memória. CRUD de credenciais. | Claude | [F5-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/38) | Dump do banco não contém nenhuma chave legível; testes de rotação da chave mestra. |
| [F5-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/40) | **Chave unificada `om-...` e gateway na nuvem**. Emissão/revogação de chaves `om-...` (só hash no banco), gateway `/v1/*` usando o Core com credenciais do cofre, rate limit justo por usuário. | Claude | [F5-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/39), [F1-08](https://github.com/kaikyolf29-hub/OPENMESH/issues/13) | Cliente externo usa `om-...` contra a nuvem; chave revogada recebe 401. |
| [F5-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/41) | **Checkout e emissão de licenças**. Integração com o provedor de pagamento (DECISIONS D4) via webhook: compra gera licença; bundle do App Principal gera licença bônus. | Claude | [F2-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/23) | Webhook de teste gera licença válida e e-mail/registro correspondente. |
| [F5-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/42) | **Sync Desktop ↔ Web (opt-in)**. Sincronizar perfis de roteamento e travas entre Desktop e Web; segredos nunca sincronizados sem consentimento explícito. | Qualquer | [F5-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/40), [F4-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/33) | Editar perfil no Desktop reflete na Web e vice-versa; modo offline desliga o sync. |
| [F5-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/43) | **apps/web: landing EN/PT + dashboard**. Landing page bilíngue com tabela comparativa Core vs Pro e preços; dashboard usando `packages/ui`. | Codex | [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25) | Lighthouse acessibilidade e performance >= 90; troca EN/PT sem recarregar. |
| [F5-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/44) | **Deploy da nuvem**. Infra (DECISIONS D5), banco gerenciado, segredos, domínio, observabilidade básica. | Qualquer | [F5-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/40) | Ambiente de staging acessível com deploy automático da main. |

## F6 — Studio V1 Max (multimídia e 3D)

_Pro._ Jobs assíncronos de 3D, vídeo, imagem e áudio com custo por ativo e Trava de Gastos.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F6-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/45) | **API de jobs multimídia**. `POST /v1/media/jobs` e `GET /v1/media/jobs/{id}`, tabela `media_jobs`, poller e recepção de webhooks, entrega de arquivo/URL com nome virtual Studio V1 Max. | Claude | [F2-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/18), [F1-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/6) | Job mock percorre queued → running → succeeded com resultado acessível. |
| [F6-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/46) | **Adaptadores 3D (Meshy, Tripo, depois Rodin e Luma)**. MediaProviderAdapter para geração 3D (GLB/texturas). Confirmar APIs e preços atuais na documentação oficial. | Codex | [F6-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/45) | Geração real de um GLB por provedor documentada no PR. |
| [F6-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/47) | **Adaptadores de vídeo (Runway, Kling, Higgsfield, Luma)**. MediaProviderAdapter para vídeo com custo por segundo. Confirmar APIs e preços atuais. | Codex | [F6-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/45) | Geração real de um vídeo curto por provedor documentada no PR. |
| [F6-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/48) | **Custo por ativo, Trava de Gastos e fallback entre equivalentes**. Estimativa de custo por job integrada ao pre-flight; fallback para provedor equivalente só com permissão do usuário. | Claude | [F6-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/45), [F2-04](https://github.com/kaikyolf29-hub/OPENMESH/issues/21) | Job acima do limite por requisição é bloqueado antes de chamar o provedor. |
| [F6-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/49) | **UI de jobs multimídia**. Fila de jobs, progresso, preview de GLB e vídeo, custo por ativo. | Codex | [F6-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/45), [F3-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/25) | Preview funciona para GLB e MP4 nos dois idiomas. |
| [F6-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/54) | **Voz e transcrição locais pelo Ignis**. Usar o Ignis como provedor de áudio gratuito da Studio V1 Max: `/v1/audio/speech`, `/v1/audio/transcriptions` e `/v1/audio/translations`. Tratar 503 `audio_nao_preparado`. Mostrar a licença de cada voz (OmniVoice é CC BY-NC 4.0, não comercial; Kokoro e outras de uso comercial quando o Ignis tiver) e oferecer o interruptor 'só licenças de uso comercial', que filtra e bloqueia as não comerciais (repassando `somente_uso_comercial` ao Ignis quando existir). | Qualquer | [F6-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/45), [F1-05](https://github.com/kaikyolf29-hub/OPENMESH/issues/10) | Fala e transcrição atendidas pelo Ignis local; com o interruptor ligado, nenhuma voz não comercial é oferecida nem usada; aviso de licença na UI e na CLI. |

## F7 — Lançamento

_Core+Pro._ Revisão de segurança, documentação pública e releases v1.0.

| ID | Tarefa | Agente | Depende de | Pronto quando |
|---|---|---|---|---|
| [F7-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/50) | **Revisão de segurança**. Revisar cofre, redator de logs, licença, gateway, CORS, dependências. Corrigir ou abrir issues. | Claude | [F5-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/40), [F4-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/33), [F2-06](https://github.com/kaikyolf29-hub/OPENMESH/issues/23) | Relatório em `docs/security-review.md` sem achado crítico aberto. |
| [F7-02](https://github.com/kaikyolf29-hub/OPENMESH/issues/51) | **Docs públicas e cross-promotion**. Site/guia de docs EN/PT; selo 'Powered by [App Principal] Ecosystem' no README, `om --about` e rodapé do dashboard. | Qualquer | [F1-12](https://github.com/kaikyolf29-hub/OPENMESH/issues/17) | Docs publicadas; links conferidos. |
| [F7-03](https://github.com/kaikyolf29-hub/OPENMESH/issues/52) | **Releases v1.0 (Core e Pro)**. Publicar Core no npm + GitHub Release; publicar instaladores Pro assinados. | Codex | [F7-01](https://github.com/kaikyolf29-hub/OPENMESH/issues/50), [F4-07](https://github.com/kaikyolf29-hub/OPENMESH/issues/37) | Instalação limpa a partir dos artefatos publicados funciona. |
