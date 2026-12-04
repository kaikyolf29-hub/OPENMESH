# OpenMesh — Roadmap e plano de execução

Plano para construir o que está em [SPEC.md](./SPEC.md), com a arquitetura de
[ARCHITECTURE.md](./ARCHITECTURE.md). Regras de trabalho entre Codex e Claude em
[AGENTS.md](../AGENTS.md).

## Formato: 3 etapas, 2 pacotes grandes por etapa

O trabalho está em **3 etapas**. Cada etapa tem **um pacote do Codex e um do Claude**, que
rodam em paralelo. Cada pacote é **uma issue grande** com uma lista de entregas, feita numa
sessão longa e com esforço alto, em vez de dezenas de tarefas pequenas. Isso economiza limite:
o agente carrega o contexto uma vez e entrega um bloco inteiro.

- **Codex** fica com o que precisa da máquina do Kaiky e de ferramentas locais: Ignis e
  hardware real, Tauri e instaladores, testes com chaves reais e as telas de UI.
- **Claude** fica com o núcleo lógico verificável por testes na nuvem: contratos, roteador,
  resiliência, normalização entre provedores, Trava de Gastos, Stateful Failover, banco,
  servidor da nuvem, testes E2E e revisão.
- **Status vive nas issues** (checklist marcada conforme as entregas entram na `main`). Este
  arquivo muda só quando o plano muda.
- Dentro de um pacote, pode haver mais de um PR quando um bloco precisa entrar antes (o caso
  principal é a fundação da Etapa 1, que destrava o Codex).

## Ordem e paralelismo

```
Etapa 1  Claude: fundação ──▶ roteador + provedores pagos ──▶ E2E
         Codex:        (espera a fundação) ──▶ provedores grátis + Ignis + CLI + npm
         Kaiky: cola o prompt do Ignis embutido no chat do Ignis (a qualquer momento)
Etapa 2  Claude: motor Pro (banco, custos, trava, failover, licença, API do Inspetor)
         Codex:  dashboard + Desktop Tauri com Ignis embutido + instaladores
Etapa 3  Claude: nuvem (auth, cofre, gateway om-, licenças, sync) + jobs multimídia + segurança
         Codex:  site + provedores de 3D/vídeo + UI de jobs + voz local + releases
```

Uma etapa começa quando a anterior estiver na `main`, com uma exceção: dentro da etapa, o
Codex só depende do primeiro PR do Claude (Etapa 1) ou do contrato da API do Inspetor (Etapa 2).

**Bloqueios por decisão** ([DECISIONS.md](./DECISIONS.md)): provedor de pagamento (D4) e infra
da nuvem (D5), ambos na Etapa 3. O Ignis embutido depende das mudanças no próprio Ignis, pedidas
pelo prompt em [docs/ignis/PROMPT_IGNIS_EMBUTIDO.md](./ignis/PROMPT_IGNIS_EMBUTIDO.md).


## Etapa 1 — Core funcionando (open source)

No fim: `om serve` roda localmente, responde como a API da OpenAI pelos três nomes virtuais, troca de provedor sozinho quando um falha e usa o Ignis e as APIs gratuitas. É o OpenMesh Core que vai para o GitHub/npm.


### Claude: Fundação, roteador e provedores pagos ([#56](https://github.com/kaikyolf29-hub/OPENMESH/issues/56))

Comece por aqui: o primeiro PR (fundação: F0-01 a F0-05) destrava o Codex e deve entrar na main o quanto antes. Depois o roteador completo.

- [ ] **Scaffold do monorepo** `F0-01`. pnpm workspaces + Turborepo, tsconfig base strict, Biome, Vitest. Pacotes vazios com package.json e index: core, cli, i18n, db, pro-features, ui. Apps vazios: desktop, server, web. Scripts raiz: lint, typecheck, test, build.
  - _Pronto quando:_ `pnpm install && pnpm lint && pnpm typecheck && pnpm test && pnpm build` passam no repo limpo; estrutura igual a ARCHITECTURE.md seção 3.
- [ ] **CI no GitHub Actions** `F0-02`. Workflow em PR e push na main: install com cache, lint, typecheck, test, build (Turborepo só nos pacotes afetados).
  - _Pronto quando:_ PR de teste mostra os checks; falha de lint ou teste deixa o PR vermelho.
- [ ] **Pacote i18n + regra contra texto fixo** `F0-03`. `packages/i18n/locales/en.json` e `pt.json` com namespaces por pacote. Função `t()` tipada a partir do en.json. Teste de paridade de chaves EN/PT. Regra de lint que acusa string literal visível ao usuário fora dos locales (UI e mensagens de CLI/erro). Inclui nomes e descrições dos 4 níveis de esforço.
  - _Pronto quando:_ Chave faltando em pt.json quebra o teste; string fixa em componente/CLI quebra o lint; `t('effort.deep.label')` retorna Deep/Profundo.
- [ ] **Contratos do Core + registro de modelos virtuais** `F0-04`. Implementar `packages/core/src/contracts` conforme ARCHITECTURE.md seção 4: VirtualModelId, Line, Effort, Intent, ProviderAdapter, MediaProviderAdapter, Normalized*, FailureKind, QuotaSnapshot, RouterHooks (no-op padrão). Registro dos 3 modelos virtuais com IDs e nomes exatos.
  - _Pronto quando:_ Tipos exportados e documentados; teste garante IDs `mesh-go`, `mesh-pro`, `kanata-3.1` e esforços `instant/balanced/deep/max`.
- [ ] **Schema de configuração e loader** `F0-05`. Schema Zod para `openmesh.config.json|yaml` (provedores, credenciais via env, perfis de roteamento, esforço padrão, idioma, flag de variantes com sufixo). Loader que mescla arquivo + `.env` + variáveis de ambiente. Gerar `openmesh.config.example.json`.
  - _Pronto quando:_ Config inválida gera erro legível (via i18n) com o caminho do campo; exemplo carrega sem erro.
- [ ] **Servidor Hono compatível com OpenAI** `F1-01`. `GET /v1/models` (com `openmesh.line` e `openmesh.efforts`, variantes com sufixo opcionais), `POST /v1/chat/completions` com e sem stream SSE, formato de erro OpenAI com mensagens do i18n. `model` da resposta sempre é o ID virtual.
  - _Pronto quando:_ SDK oficial da OpenAI (Node e Python) conversa com o servidor usando um adaptador mock, com e sem stream.
- [ ] **Resolução do nível de esforço** `F1-02`. Precedência: header `X-OpenMesh-Effort` > `reasoning_effort` (low/medium/high mapeados) > sufixo `:effort` no modelo > padrão do perfil.
  - _Pronto quando:_ Testes de tabela cobrindo cada fonte e conflito entre fontes.
- [ ] **Adaptadores OpenAI, Anthropic e Gemini** `F1-04`. Conversão bidirecional entre o formato normalizado e o nativo de cada provedor: system prompt, mensagens multimodais, tool calls/resultados, streaming. `classifyError` mapeando 429, 402/403 sem crédito, 5xx e timeout.
  - _Pronto quando:_ Fixtures de request/response gravadas por provedor; ida e volta preserva mensagens e tool calls.
- [ ] **Resiliência: retry, circuit breaker e cotas** `F1-06`. Retry com backoff exponencial + jitter respeitando `Retry-After`; circuit breaker por credencial (fechado/aberto/meio-aberto); quota tracker RPM/TPM/diário alimentado por `readQuota`; fila com limite de concorrência por credencial.
  - _Pronto quando:_ Testes com relógio falso cobrindo abertura, meia-abertura e fechamento do circuito e respeito ao Retry-After.
- [ ] **Classificador de intenção heurístico** `F1-07`. Classifica mensagens em chat/code/reasoning/long_context/vision/image/audio/video/3d por heurística (tamanho de contexto, blocos de código, anexos, palavras-chave EN/PT). Interface pronta para trocar por classificador no Ignis depois.
  - _Pronto quando:_ Tabela de ao menos 40 prompts EN/PT com intenção esperada, acerto mínimo de 90%.
- [ ] **Router com fallback básico e modo direto** `F1-08`. Monta candidatos a partir do perfil (prioridade + intenções + esforços), filtra circuito aberto/sem cota, chama hooks (no-op no Core), faz fallback antes do primeiro token, suporta modo direto (modelo travado) e Ignis como fallback offline.
  - _Pronto quando:_ Cenário com 3 candidatos onde o 1º dá 429 e o 2º dá 503 termina no 3º, sem mudar o `model` na resposta.
- [ ] **Logging estruturado com redator de segredos** `F1-10`. Logger JSON/pretty com níveis; redator obrigatório para Authorization, x-api-key e campos que contenham `key`/`secret`/`token`.
  - _Pronto quando:_ Teste prova que nenhuma chave aparece em log, nem em erro de provedor repassado.
- [ ] **E2E do Core** `F1-11`. Teste ponta a ponta: SDK OpenAI → `om serve` → provedores mock com 429/503/stream → fallback → resposta com ID virtual.
  - _Pronto quando:_ Roda no CI em menos de 2 minutos.
- [ ] **Contrato: esforço e `strict` no pedido normalizado** (PR pequeno com label `contract-change`). Adicionar `effort` ao `NormalizedChatRequest` para cada adaptador mapear ao controle nativo (OpenAI `reasoning_effort` só em modelos de raciocínio, Anthropic thinking/effort, Gemini thinking level), e `strict` em `ToolDefinition` e no formato `json_schema` (com `name`). Veio da revisão do PR #64.
  - _Pronto quando:_ Os adaptadores OpenAI, Anthropic e Gemini mapeiam o esforço e o `strict` para o controle nativo, com testes; merge só com o OK do Kaiky.
- [ ] **API compatível com a Anthropic** `F1-13`. Além do formato OpenAI, o `om serve` responde no formato da Anthropic: `POST /v1/messages` com e sem stream SSE (`message_start`, `content_block_*`, `message_delta`, `message_stop`), tool use, imagens, `system`, `thinking` mapeado para o esforço, `POST /v1/messages/count_tokens` (estimativa) e erros no formato da Anthropic com mensagens do i18n. Aceita a chave em `x-api-key` ou `Authorization: Bearer` e repassa ou ignora `anthropic-version`/`anthropic-beta` conforme o protocolo de gateway do Claude Code (https://code.claude.com/docs/en/llm-gateway-protocol, conferir na hora). Mesmos nomes virtuais; nomes `claude-*` podem ser mapeados para um modelo virtual pela config.
  - _Pronto quando:_ SDK oficial da Anthropic conversa com o servidor (com e sem stream, tool use, erros) e o Claude Code funciona apontando `ANTHROPIC_BASE_URL` para o `om serve`.


### Codex: Provedores grátis, Ignis, CLI e publicação ([#57](https://github.com/kaikyolf29-hub/OPENMESH/issues/57))

Comece quando o PR de fundação do Claude (contratos + config) estiver na main. Enquanto isso, dá para estudar as APIs gratuitas e testar o Ignis na máquina.

- [ ] **Adaptador OpenAI-compatível + presets gratuitos** `F1-03`. Adaptador base para APIs no formato OpenAI. Presets para NVIDIA NIM, Groq, GitHub Models, OpenCode e Google AI Studio (endpoint compatível, se existir). Confirmar URLs, modelos e limites gratuitos atuais na documentação oficial de cada um e registrar a fonte no código. Leitura de headers de rate limit para `readQuota`.
  - _Pronto quando:_ Teste com servidor mock por preset; teste manual opcional com chaves reais documentado no PR.
- [ ] **Adaptadores Ignis e Ollama** `F1-05`. Adaptador Ignis estendendo o OpenAI-compatível, seguindo SPEC.md seção 6.1 (contrato `CONTRATO_VALKODE.md`, API 1): descobrir a porta no `config.json` do Ignis (Linux, Flatpak, Windows) com fallback 11470 e URL manual; saúde por `GET /motor/versao` exigindo `api == 1`; listar modelos de `/v1/models` ignorando `ignis.embeddings` e `ignis.tipo` voz/transcricao; preferir o modelo `carregado`; recusar conversa maior que `contexto_carregado`; mapear 409 ocupado, 502 motor_sem_resposta, 503 ignis_pausado/sem_motor/sem_modelo, 404 e 499 para FailureKind; repassar `reasoning_content`; `enable_thinking: false` no esforço instant; cancelar fechando a conexão. Adaptador Ollama simples para macOS e para quem não usa o Ignis.
  - _Pronto quando:_ Testes contra um servidor mock que imita o contrato do Ignis (inclusive cada erro); teste manual na máquina do Kaiky com o Ignis 0.3.x aberto, descrito no PR.
- [ ] **Provedores personalizados (link + chave)**. Qualquer provedor OpenAI-compatível adicionado pela config com URL e chave, entrando em qualquer linha; headers `X-OpenMesh-Provider` e `X-OpenMesh-Model` nas respostas (desligáveis); `om status` mostra o modelo real atual (SPEC.md 3.1).
  - _Pronto quando:_ Provedor novo adicionado só pela config responde pelo Mesh Go e aparece em `om status` e nos headers.
- [ ] **CLI `openmesh` / `om`** `F1-09`. Comandos: serve, models, status, logs, config --lang en|pt, config set/get, --about. Todas as mensagens via i18n. Detecção opcional de idioma na primeira execução.
  - _Pronto quando:_ `om --help` em EN por padrão e em PT após `om config --lang pt`; `om serve` sobe o servidor.
- [ ] **README EN/PT e publicação npm** `F1-12`. README em inglês com versão PT (`README.pt-BR.md`), guia de configuração, exemplos com clientes populares, menção discreta ao ecossistema. Pipeline de publicação npm (dry-run até o lançamento).
  - _Pronto quando:_ `npm pack` gera pacote instalável; `npx` do tarball sobe o servidor.


## Etapa 2 — Motor Pro, dashboard e Desktop

No fim: app Desktop instalável com o Ignis embutido e invisível, dashboard bilíngue, histórico, custos, Trava de Gastos, Stateful Failover e licença Pro funcionando offline.


### Claude: Motor Pro ([#58](https://github.com/kaikyolf29-hub/OPENMESH/issues/58))

Banco, histórico, custos, Trava de Gastos, Stateful Failover, licença e API do Inspetor. O contrato da API do Inspetor (F2-07) deve sair cedo para o Codex montar as telas.

- [ ] **Pacote db: schema Drizzle SQLite + Postgres** `F2-01`. Implementar as tabelas de ARCHITECTURE.md seção 7 nos dois dialetos, com migrações e índices. Dinheiro em micros inteiros.
  - _Pronto quando:_ Migrações sobem em SQLite e Postgres (Postgres via container no CI); teste garante que os dois schemas têm as mesmas colunas.
- [ ] **Histórico persistente e contagem de tokens** `F2-02`. Hook `afterRequest` grava `requests` e `request_attempts` com tentativas, fallbacks, motivo, tokens e latência.
  - _Pronto quando:_ Requisição com 1 fallback gera 1 linha em requests e 2 em request_attempts.
- [ ] **Tabela de preços, custo, economia e câmbio** `F2-03`. Seed de preços por modelo e por unidade de mídia com `source_url` e `effective_from` (confirmar preços atuais nas páginas oficiais). Calculadora de custo real e de valor economizado (vs. modelo pago de referência configurável). Câmbio USD/BRL com cache.
  - _Pronto quando:_ Testes de cálculo com casos de tokens, segundos de vídeo e ativo 3D.
- [ ] **Presets pagos do Mesh Pro**. DeepSeek, xAI (Grok), Qwen (Alibaba Cloud, endpoint internacional), Moonshot (Kimi), Z.ai (GLM), Mistral, OpenRouter, Together AI, Fireworks e DeepInfra como presets OpenAI-compatíveis (`createOpenAIWireAdapter`), com URL, modelos padrão, leitura de cota e preço por modelo na tabela do F2-03 (fonte oficial e data em cada linha). Levantamento: https://claude.ai/artifact/FdkSH8MmVr82JvS1ZYKGPb
  - _Pronto quando:_ Cada preset tem teste com fixture e linha de preço com fonte e data.
- [ ] **Política de dados dos provedores**. Metadados por preset (treina com os dados: sim/não/depende do modelo; uso em produção permitido ou só protótipo; URL dos termos) e filtro `privacy.noTraining` no roteador que tira do plano os candidatos que treinam com os dados. Exposto na API do Inspetor para o catálogo mostrar o aviso e o interruptor.
  - _Pronto quando:_ Com `privacy.noTraining` ligado, nenhum candidato que treina com os dados entra no plano (teste).
- [ ] **Trava de Gastos (Hard Spending Cap)** `F2-04`. Hook `beforeAttempt`: estimativa pre-flight, reservas para concorrência, limites global/provedor/linha/requisição em dia/mês, ação hard stop ou downgrade para Mesh Go, eventos de alerta 50/80/100% expostos para UI e CLI.
  - _Pronto quando:_ 10 requisições concorrentes nunca ultrapassam o teto; downgrade responde pelo Mesh Go; alertas disparam uma vez por limiar e período.
- [ ] **Stateful Failover** `F2-05`. Hook `onStreamFailure`: checkpoint do estado normalizado + saída parcial já entregue + tool state; retomada no próximo provedor (inclusive entre OpenAI/Anthropic/Gemini) continuando o mesmo stream SSE do cliente.
  - _Pronto quando:_ Stream que cai no meio continua no outro provedor sem o cliente perceber troca de modelo; teste com tool call pendente.
- [ ] **Licença Pro: emissão e validação offline** `F2-06`. Formato de licença assinado com Ed25519 (JWT EdDSA), emissão no servidor, ativação única online, cache local criptografado, validação offline. Gating: hooks Pro só são registrados com licença válida.
  - _Pronto quando:_ Sem rede após ativação o Pro continua ativo; licença adulterada é recusada.
- [ ] **API do Inspetor** `F2-07`. `GET /openmesh/status` (provedores, saúde, latência, circuito, cotas) e `GET /openmesh/usage` (histórico paginado, agregados de custo/economia por dia/mês/provedor). Stream de eventos ao vivo (SSE) para o dashboard.
  - _Pronto quando:_ Contrato documentado com exemplos; testes de paginação e agregação.
- [ ] **E2E da UI e auditoria i18n** `F3-06`. Playwright cobrindo as telas nos dois idiomas; verificação automática de chaves faltando e strings fixas.
  - _Pronto quando:_ Suite roda no CI.


### Codex: Dashboard e Desktop com Ignis embutido ([#59](https://github.com/kaikyolf29-hub/OPENMESH/issues/59))

UI compartilhada e app Tauri. Depende das mudanças no Ignis (F4-08, feitas pelo chat do Ignis com o prompt em docs/ignis/PROMPT_IGNIS_EMBUTIDO.md).

- [ ] **Mais presets grátis do Mesh Go**. OpenRouter (modelos `:free`), Cerebras, Mistral (plano Experiment), Cloudflare Workers AI, SambaNova e Z.ai (GLM Flash, concorrência 1), no mesmo formato dos presets do #57, com URL, modelos padrão, leitura de cota e política de dados (campos do pacote #58) conferidos na documentação oficial, fonte no código. Se Cerebras ou SambaNova não tiverem mais cota grátis permanente, ficam de fora e isso vai no PR. Levantamento: https://claude.ai/artifact/FdkSH8MmVr82JvS1ZYKGPb
  - _Pronto quando:_ Cada preset testado com chave real (ambiente descrito no PR, sem a chave) e cota lida dos headers.
- [ ] **Design system e base da UI bilíngue** `F3-01`. `packages/ui`: tokens, tema claro/escuro, componentes base, layout do dashboard, i18next ligado aos locales com seletor EN/PT que troca sem recarregar estado.
  - _Pronto quando:_ Storybook (ou página de exemplos) com componentes nos dois idiomas e temas.
- [ ] **Visão geral, status ao vivo e Modo Transparente** `F3-02`. Tela inicial: modelo virtual + esforço ativos, status dos provedores, alternância entre Modo Unificado e Modo Transparente (provedor/modelo real ao vivo, cotas).
  - _Pronto quando:_ Alternar o modo mostra/esconde o modelo real em tempo real com dados do Inspetor.
- [ ] **Provedores, chaves e perfis de roteamento** `F3-03`. CRUD de credenciais (sem nunca exibir a chave depois de salva), editor de perfis: ordem de prioridade, especialidade por intenção/esforço, modo direto.
  - _Pronto quando:_ Fluxo completo com API mock; nenhuma chave aparece no DOM após salvar.
- [ ] **Telas de catálogo aberto**. Adicionar provedor colando link + chave (incluindo Higgsfield, Meshy, Runway no Kanata 3.1), escolher modelos por linha, baixar modelos locais pelo Ignis (catálogo, busca e link do Hugging Face, Ollama/LM Studio) com a licença de cada um e o filtro 'só uso comercial' (SPEC.md 3.1). Cada provedor mostra a política de dados (treina ou não, só protótipo) com o interruptor 'só provedores que não treinam com meus dados', no mesmo estilo do aviso de licença da voz.
  - _Pronto quando:_ Fluxo completo de adicionar provedor e baixar modelo local pelo Ignis embutido, nos dois idiomas.
- [ ] **Tela Conectar**. Gerar, mostrar uma vez e revogar a chave local do servidor; mostrar a URL base e exemplos prontos para copiar nos dois formatos: SDK da OpenAI, SDK da Anthropic, Claude Code (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`), Cursor, Continue e curl, usando os nomes virtuais.
  - _Pronto quando:_ Os exemplos copiados funcionam como estão contra o `om serve`: SDK da OpenAI, SDK da Anthropic e Claude Code.
- [ ] **Histórico e custos** `F3-04`. Tabela de execuções com filtros e detalhe de tentativas; gráficos de gasto vs. economia por dia/mês/provedor em USD/BRL.
  - _Pronto quando:_ Dados de exemplo renderizam em EN e PT com formatação de moeda e data por locale.
- [ ] **Tela da Trava de Gastos** `F3-05`. Configuração de limites, ação ao atingir o teto e visualização de alertas e consumo atual.
  - _Pronto quando:_ Criar e editar limites com validação; alertas 50/80/100 aparecem.
- [ ] **Shell Tauri 2** `F4-01`. `apps/desktop` com Tauri 2 carregando `packages/ui`, janela, bandeja, menu, seletor de idioma persistido.
  - _Pronto quando:_ Build de desenvolvimento roda em Windows, macOS e Linux.
- [ ] **Core como sidecar** `F4-02`. Empacotar o servidor do Core como binário único por plataforma, iniciado/parado/monitorado pelo Tauri, porta configurável.
  - _Pronto quando:_ Fechar o app encerra o sidecar; travamento do sidecar é reiniciado e logado.
- [ ] **Cofre do SO para chaves** `F4-03`. Guardar segredos no Keychain/Credential Manager/Secret Service; o banco guarda só `secret_ref`.
  - _Pronto quando:_ Nenhum segredo em texto puro no disco (verificado por busca no diretório de dados).
- [ ] **Modo embutido no Ignis (feito no repo do Ignis)** `F4-08`. Mudanças no repositório do Ignis para ele rodar invisível dentro do OpenMesh: flags de modo embutido no `ignis-cli servir`, porta livre informada no stdout, encerrar com o processo pai, ver modelos do Ignis instalado, CPU% e VRAM ao vivo em `/motor/estado`, e voz com licença comercial + `somente_uso_comercial`. O Kaiky passa o prompt pronto em `docs/ignis/PROMPT_IGNIS_EMBUTIDO.md` para o chat do Ignis. Aqui só se acompanha e se confere o contrato novo.
  - _Pronto quando:_ Versão do Ignis publicada com o modo embutido e o `CONTRATO_VALKODE.md` atualizado; SPEC.md seção 6.1 do OpenMesh atualizada com a tag usada.
- [ ] **Ignis embutido e invisível no Desktop** `F4-04`. Conforme ARCHITECTURE.md seção 6: compilar o `ignis-cli` de uma tag fixada do Ignis no CI do OpenMesh, empacotar como sidecar do Tauri e rodar `ignis-cli servir` em modo embutido (pasta de dados do OpenMesh, porta livre lida da linha JSON do stdout, sem bandeja nem atualizador, encerra junto com o app). Primeiro uso: etapa 'preparando o motor local' chamando `/motor/preparar`. Mostrar fase, placa e motor lidos do Ignis. Não reimplementar detecção de placa. No macOS, esconder e usar Ollama.
  - _Pronto quando:_ Numa máquina limpa, a pessoa instala só o OpenMesh e conversa com o Mesh Go rodando no Ignis sem ver nenhuma janela do Ignis; fechar o OpenMesh libera a placa. Testado na máquina real do Kaiky.
- [ ] **Métricas do Ignis no Inspetor** `F4-05`. Ler `GET /motor/estado` do Ignis (fase, VRAM total/livre, RAM, motor, modelo carregado, tokens/s de leitura e geração) e medir CPU% pelo próprio Desktop (o Ignis não informa CPU). Mostrar no Modo Transparente.
  - _Pronto quando:_ Gráfico ao vivo de VRAM/RAM/CPU e tokens/s durante uma geração local no Ignis.
- [ ] **Ativação de licença no Desktop** `F4-06`. Tela de ativação, armazenamento seguro, modo offline, mensagens via i18n.
  - _Pronto quando:_ Ativar uma vez e usar desconectado; revogação respeitada quando online.
- [ ] **Instaladores e auto-update** `F4-07`. Pipeline de release gerando .exe, .dmg, .AppImage e .deb, com auto-update do Tauri assinado pela chave do atualizador. Sem certificado pago do Windows e da Apple (D22): o instalador do Windows sai sem assinatura e o app do macOS com assinatura ad hoc.
  - _Pronto quando:_ Instalar versão N e atualizar para N+1 automaticamente nas três plataformas.


## Etapa 3 — Web, Kanata 3.1 e lançamento

No fim: versão Web com conta, cofre e chave `om-...`, checkout de licenças, linha Kanata 3.1 (3D, vídeo, voz) e releases v1.0 do Core e do Pro.


### Claude: Nuvem, jobs multimídia e segurança ([#60](https://github.com/kaikyolf29-hub/OPENMESH/issues/60))

Servidor da nuvem, cofre, gateway, licenças, sync, API de jobs com a camada de texto, custo por ativo e revisão de segurança.

- [ ] **apps/server: Hono + Postgres + auth** `F5-01`. Servidor da nuvem com Better Auth (e-mail + OAuth), sessões, usuários, migrações Postgres.
  - _Pronto quando:_ Cadastro, login e logout com testes de integração.
- [ ] **Cofre de chaves AES-256-GCM** `F5-02`. Criptografia em repouso com chave mestra fora do banco, nonce por registro, descriptografia só em memória. CRUD de credenciais.
  - _Pronto quando:_ Dump do banco não contém nenhuma chave legível; testes de rotação da chave mestra.
- [ ] **Chave unificada `om-...` e gateway na nuvem** `F5-03`. Emissão/revogação de chaves `om-...` (só hash no banco), gateway `/v1/*` usando o Core com credenciais do cofre, rate limit justo por usuário. O gateway fala os dois formatos do Core: OpenAI (`/v1/chat/completions`) e Anthropic (`/v1/messages`), com a chave em `Authorization: Bearer` ou `x-api-key`, para plugar em qualquer cliente, inclusive o Claude Code.
  - _Pronto quando:_ Cliente externo usa `om-...` contra a nuvem; chave revogada recebe 401.
- [ ] **Adaptadores de nuvens corporativas**. AWS Bedrock (assinatura SigV4), Google Vertex AI (conta de serviço) e Azure AI Foundry (deployments) no Mesh Pro, com preços na tabela do F2-03. Conferir as APIs atuais na documentação oficial.
  - _Pronto quando:_ Fixtures de request/response por nuvem; assinatura SigV4 testada com os vetores de exemplo da AWS.
- [ ] **Checkout e emissão de licenças** `F5-04`. Integração com o provedor de pagamento (DECISIONS D4) via webhook: compra gera licença; bundle do App Principal gera licença bônus.
  - _Pronto quando:_ Webhook de teste gera licença válida e e-mail/registro correspondente.
- [ ] **Sync Desktop ↔ Web (opt-in)** `F5-05`. Sincronizar perfis de roteamento e travas entre Desktop e Web; segredos nunca sincronizados sem consentimento explícito.
  - _Pronto quando:_ Editar perfil no Desktop reflete na Web e vice-versa; modo offline desliga o sync.
- [ ] **API de jobs multimídia** `F6-01`. `POST /v1/media/jobs` e `GET /v1/media/jobs/{id}`, tabela `media_jobs`, poller e recepção de webhooks, entrega de arquivo/URL com nome virtual Kanata 3.1.
  - _Pronto quando:_ Job mock percorre queued → running → succeeded com resultado acessível.
- [ ] **Camada de texto do Kanata 3.1 e regra de encadeamento**. Modelo de texto que interpreta o pedido, escolhe o tipo de mídia, escreve o prompt no formato de cada provedor e preenche parâmetros, só quando o provedor não entende bem o pedido como veio (flag por provedor/modelo). Mesma regra no roteador para auxiliares (transcrição, descrição de imagem): só encadeia quando o modelo final precisa (SPEC.md 3 e 5). Texto vem da linha grátis por padrão, ou do Mesh Pro, sob a Trava de Gastos.
  - _Pronto quando:_ Pedido em linguagem natural vira um job de vídeo/3D com prompt e parâmetros certos; provedor marcado como 'entende texto' recebe o pedido direto, sem chamada extra.
- [ ] **Custo por ativo, Trava de Gastos e fallback entre equivalentes** `F6-04`. Estimativa de custo por job integrada ao pre-flight; fallback para provedor equivalente só com permissão do usuário.
  - _Pronto quando:_ Job acima do limite por requisição é bloqueado antes de chamar o provedor.
- [ ] **Revisão de segurança** `F7-01`. Revisar cofre, redator de logs, licença, gateway, CORS, dependências. Corrigir ou abrir issues.
  - _Pronto quando:_ Relatório em `docs/security-review.md` sem achado crítico aberto.


### Codex: Site, provedores de mídia e releases ([#61](https://github.com/kaikyolf29-hub/OPENMESH/issues/61))

Landing e dashboard Web, adaptadores 3D/vídeo (Meshy, Tripo, Higgsfield, Runway, Kling...), UI de jobs, voz local pelo Ignis, deploy e releases.

- [ ] **apps/web: landing EN/PT + dashboard** `F5-06`. Landing page bilíngue com tabela comparativa Core vs Pro e preços; dashboard usando `packages/ui`. Inclui a página de chaves `om-...` com os mesmos exemplos da tela Conectar do Desktop (OpenAI, Anthropic, Claude Code).
  - _Pronto quando:_ Lighthouse acessibilidade e performance >= 90; troca EN/PT sem recarregar.
- [ ] **Adaptadores 3D (Meshy, Tripo, depois Rodin e Luma)** `F6-02`. MediaProviderAdapter para geração 3D (GLB/texturas). Confirmar APIs e preços atuais na documentação oficial.
  - _Pronto quando:_ Geração real de um GLB por provedor documentada no PR.
- [ ] **Adaptadores de vídeo (Runway, Kling, Higgsfield, Luma)** `F6-03`. MediaProviderAdapter para vídeo com custo por segundo. Confirmar APIs e preços atuais.
  - _Pronto quando:_ Geração real de um vídeo curto por provedor documentada no PR.
- [ ] **UI de jobs multimídia** `F6-05`. Fila de jobs, progresso, preview de GLB e vídeo, custo por ativo.
  - _Pronto quando:_ Preview funciona para GLB e MP4 nos dois idiomas.
- [ ] **Voz e transcrição locais pelo Ignis** `F6-06`. Usar o Ignis como provedor de áudio gratuito do Kanata 3.1: `/v1/audio/speech`, `/v1/audio/transcriptions` e `/v1/audio/translations`. Tratar 503 `audio_nao_preparado`. Mostrar a licença de cada voz (OmniVoice é CC BY-NC 4.0, não comercial; Kokoro e outras de uso comercial quando o Ignis tiver) e oferecer o interruptor 'só licenças de uso comercial', que filtra e bloqueia as não comerciais (repassando `somente_uso_comercial` ao Ignis quando existir).
  - _Pronto quando:_ Fala e transcrição atendidas pelo Ignis local; com o interruptor ligado, nenhuma voz não comercial é oferecida nem usada; aviso de licença na UI e na CLI.
- [ ] **Deploy da nuvem** `F5-07`. Infra (DECISIONS D5), banco gerenciado, segredos, domínio, observabilidade básica.
  - _Pronto quando:_ Ambiente de staging acessível com deploy automático da main.
- [ ] **Docs públicas e cross-promotion** `F7-02`. Site/guia de docs EN/PT; selo 'Powered by [App Principal] Ecosystem' no README, `om --about` e rodapé do dashboard.
  - _Pronto quando:_ Docs publicadas; links conferidos.
- [ ] **Releases v1.0 (Core e Pro)** `F7-03`. Publicar Core no npm + GitHub Release; publicar instaladores Pro assinados.
  - _Pronto quando:_ Instalação limpa a partir dos artefatos publicados funciona.
