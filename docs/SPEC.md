# OpenMesh — Especificação consolidada

> **Unified AI Router & Local/Cloud Orchestrator**
>
> Este documento substitui e consolida seis especificações anteriores (spec v2, spec v3,
> complemento multimídia/trava/i18n, identidade oficial, modelo de negócios v1 e v2).
> Onde elas divergiam, vale a versão mais recente. As divergências resolvidas estão na
> seção 12. Decisões que ainda dependem do dono do projeto estão em
> [DECISIONS.md](./DECISIONS.md).

---

## 1. Visão geral

OpenMesh é um roteador e agregador de modelos de IA. Ele junta, sob poucos **Modelos
Virtuais** com nome fixo, três fontes de execução:

1. **APIs públicas/gratuitas** (NVIDIA NIM, OpenCode, Groq, Google AI Studio, GitHub Models, etc.).
2. **APIs pagas do próprio usuário** (OpenAI, Anthropic, Google Gemini), no modelo BYOK (Bring Your Own Key).
3. **Ignis**, o motor de IA local do próprio Kaiky ([kaikydev1-jpg/Ignis](https://github.com/kaikydev1-jpg/Ignis)): roda modelos GGUF no computador pelo llama.cpp, escolhendo sozinho o melhor motor da placa (ROCm, CUDA, Vulkan ou processador), e atende por uma API local compatível com a OpenAI. Detalhes na seção 6.1.

O cliente (um app estilo ChatGPT/Claude Code, um terminal, qualquer ferramenta compatível
com a API da OpenAI) enxerga só o nome do Modelo Virtual e o Nível de Esforço. A troca de
provedor, o fallback e o encadeamento multimodal acontecem por trás.

OpenMesh existe em três formas, que compartilham o mesmo núcleo:

| Forma | O que é | Camada comercial |
|---|---|---|
| **CLI / servidor local** (`openmesh`, alias `om`) | Servidor HTTP local compatível com OpenAI, configurado por arquivo | Core (grátis, open source) |
| **Desktop** (Win/Linux; macOS depois) | App gráfico com instalador 1-clique, Ignis integrado, dashboard | Pro (licença vitalícia) |
| **Web** (site + nuvem) | Conta, cofre de chaves, chave unificada `om-...`, dashboard | Pro (licença vitalícia) |

## 2. Identidade oficial

| Item | Valor |
|---|---|
| Nome do produto | **OpenMesh** |
| Subtítulo | Unified AI Router & Local/Cloud Orchestrator |
| Comando CLI | `openmesh` |
| Alias CLI | `om` |
| Motor local | **Ignis** (nunca "Iglis": os textos antigos traziam o nome errado) |

## 3. Modelos Virtuais (as três linhas)

São os únicos nomes que aparecem na UI, na CLI e em `/v1/models`. Use exatamente estes nomes e IDs.

| Linha | Nome exibido | ID técnico | Fontes por trás | Proteção financeira |
|---|---|---|---|---|
| Gratuita & Local | **Mesh Go** | `mesh-go` | APIs gratuitas + Ignis | Não precisa (custo zero) |
| Paga / Frontier | **Mesh Pro** | `mesh-pro` | Chaves pagas do usuário: OpenAI, Anthropic, Gemini | Trava de Gastos |
| Multimídia, Vídeo & 3D | **Kanata 3.1** | `kanata-3.1` | Meshy AI, Tripo 3D, Rodin, Luma, Higgsfield, Runway, Kling, Sora, Flux, ElevenLabs, Suno/Udio etc. | Trava de Gastos + custo por ativo |

Comportamento por linha:

- **Mesh Go** alterna entre provedores gratuitos e o Ignis conforme a tarefa e as cotas
  restantes. É também o destino do *downgrade* quando a Trava de Gastos dispara.
- **Mesh Pro** segue a ordem de prioridade do usuário ou um roteamento por
  especialidade (ex.: Claude para código, Gemini para contexto longo, GPT para raciocínio
  geral). Quando um provedor pago fica sem saldo ou cota no meio da tarefa, o histórico e o
  estado passam para o próximo provedor pago sem quebrar o fluxo (Stateful Failover, seção 6).
- **Kanata 3.1** trabalha com **jobs assíncronos** (não streaming de tokens): recebe o
  pedido, aciona o provedor, acompanha a fila de renderização e devolve arquivo/URL. Com
  permissão do usuário, redireciona para um provedor equivalente (ex.: Meshy → Tripo) se o
  principal cair ou ficar sem crédito.
- **Camada de texto do Kanata 3.1:** o Kanata 3.1 também tem um modelo de texto por trás. Ele
  entende o pedido em linguagem natural (de uma pessoa ou de outro modelo), decide o tipo de
  mídia (3D, vídeo, imagem, áudio), escreve o prompt no formato que o provedor de mídia rende
  melhor e preenche os parâmetros (duração, proporção, formato GLB etc.). **Só entra quando é
  preciso:** se o provedor de mídia já entende bem o pedido como veio, o texto vai direto e não
  se gasta uma chamada a mais. O modelo de texto vem da linha grátis (APIs gratuitas ou Ignis)
  por padrão, ou do Mesh Pro se a pessoa preferir, respeitando a Trava de Gastos.
- **Modo direto (travar modelo):** o usuário pode desligar o roteamento automático e fixar um
  modelo real específico naquele momento.

O Ignis participa da linha gratuita e também serve de **fallback offline de emergência**
para qualquer linha de texto quando a internet cai ou todas as APIs pagas ficam sem saldo.
Ele também oferece voz (OmniVoice) e transcrição (Whisper) locais, que o Kanata 3.1 pode
usar como provedor de áudio gratuito.

### 3.1 Catálogo aberto: a pessoa escolhe os modelos por trás

Os três nomes virtuais são fixos, mas **o que roda por trás deles é escolha da pessoa**. O
OpenMesh vem com provedores e modelos sugeridos, e a pessoa pode mudar tudo:

- **Adicionar qualquer provedor de nuvem** colando o link/endpoint e a chave: qualquer API
  compatível com OpenAI, ou provedores conhecidos com adaptador próprio (Higgsfield, Meshy,
  Tripo, Runway, Kling etc. no Kanata 3.1; OpenAI, Anthropic, Gemini no Mesh Pro;
  NVIDIA NIM, Groq, GitHub Models etc. no Mesh Go).
- **Escolher quais modelos reais entram em cada linha**, a ordem de prioridade e para qual
  intenção/esforço cada um serve. Também pode travar um modelo específico (modo direto).
- **Baixar outros modelos locais** pelo Ignis: catálogo filtrado pela placa, **qualquer modelo
  GGUF do Hugging Face** (por busca ou link) e modelos já baixados pelo Ollama/LM Studio,
  incluindo modelos de voz e transcrição.
- **Licenças visíveis em todo modelo** (local e nuvem), com o filtro "só licenças de uso
  comercial", que vale para todas as linhas.
- **Ver sempre qual modelo real respondeu.** O cliente (app, terminal) vê só o nome virtual,
  mas a pessoa vê o provedor e o modelo real de cada resposta no Modo Transparente, no
  histórico, em `om status`/`om logs` e nos headers `X-OpenMesh-Provider` e `X-OpenMesh-Model`
  das respostas (desligáveis). Na linha grátis isso mostra exatamente qual API gratuita ou
  qual modelo do Ignis atendeu.

## 4. Níveis de Esforço

O nome do modelo fica fixo. O usuário controla a profundidade pelo esforço, que decide quais
modelos e quantas etapas/agentes são acionados.

| Nível | ID técnico | EN (padrão) | PT-BR | Uso |
|---|---|---|---|---|
| 1 | `instant` | Instant | Instant (tooltip: "Instantâneo") | Respostas rápidas, modelos leves (Ignis ou APIs de baixa latência) |
| 2 | `balanced` | Balanced | Equilibrado | Uso diário, equilíbrio entre velocidade, custo e qualidade |
| 3 | `deep` | Deep | Profundo | Raciocínio pesado, arquitetura, revisão, subagentes |
| 4 | `max` | Max | Max (mantido em inglês) | Potência máxima, encadeamento completo com os modelos mais fortes |

Os níveis valem para as três linhas. No Kanata 3.1 eles mapeiam para níveis de qualidade
e duração da geração.

**Como o esforço chega pela API** (ordem de precedência, da maior para a menor):

1. Header `X-OpenMesh-Effort: deep`
2. Campo `reasoning_effort` do corpo da requisição (mapeado: `low`→`instant`, `medium`→`balanced`, `high`→`deep`; valores do OpenMesh também aceitos)
3. Sufixo no ID do modelo: `mesh-go:deep`
4. Esforço padrão do perfil de roteamento

Na saída, o esforço vira o controle do próprio provedor quando o modelo real tem um
(`reasoning_effort` na OpenAI, `effort` na Anthropic, nível de raciocínio no Gemini 3). Nos
outros, ele só escolhe os candidatos e liga ou desliga o raciocínio.

## 5. Roteamento

Para cada requisição, o roteador:

1. Resolve o Modelo Virtual e o Nível de Esforço.
2. Classifica a intenção do prompt (`code`, `chat`, `reasoning`, `long_context`, `vision`,
   `image`, `audio`, `video`, `3d`). Começa com heurística; pode evoluir para um classificador
   leve rodando no Ignis.
3. Monta a lista ordenada de candidatos (provedor + modelo real) a partir do perfil de
   roteamento do usuário, filtrando quem está com circuito aberto, sem cota ou sem saldo.
4. Passa pela Trava de Gastos se o candidato for pago (seção 7).
5. Executa e, em caso de falha, segue para o próximo candidato (seção 6).
6. Registra a execução (seção 8).

**Encadeamento multimodal:** um fluxo pode combinar modelos especializados (um para código,
outro para imagem, outro para mídia) sob o mesmo nome virtual.

**Regra geral do encadeamento:** um modelo auxiliar (texto, visão, transcrição) só é chamado
quando a etapa seguinte precisa dele para funcionar ou para render bem. Por exemplo: transcrever
um áudio antes de mandar para um modelo que só lê texto, descrever uma imagem para um modelo sem
visão, ou reescrever um pedido para um gerador de vídeo. Se o modelo final já entende a entrada
como ela veio, nada é encadeado.

## 6. Fallback e Stateful Failover

Há dois níveis, e a fronteira entre eles define o que é Core e o que é Pro:

| | Fallback básico (Core) | Stateful Failover (Pro) |
|---|---|---|
| Quando | Falha **antes** de qualquer token ser entregue ao cliente | Falha **no meio** de um stream, de uma tarefa de agente ou de uma sessão longa |
| O que faz | Reenvia a mesma requisição ao próximo candidato | Empacota histórico normalizado, saída parcial já entregue e estado de ferramentas; retoma no próximo provedor a partir de onde parou |
| Formatos | Provedores com o mesmo formato (OpenAI-compatível) | Normaliza entre OpenAI, Anthropic e Gemini (mensagens, tool calls, system prompts) |
| Gatilhos | HTTP 429, 503, 5xx, timeout | Os mesmos + 402/403 (sem crédito/cota) e quedas de conexão em stream |

Mecanismos comuns (Core): fila, retry com backoff exponencial e jitter, respeito ao
`Retry-After`, **circuit breaker** por credencial (fechado → aberto → meio-aberto) e
rastreio de cotas RPM/TPM/diárias a partir dos headers de rate limit de cada provedor.

O nome do modelo na resposta ao cliente **nunca muda** durante um fallback.

### 6.1 Ignis como provedor

Fonte: [contrato da API v1 do Ignis 0.5.0](https://github.com/kaikydev1-jpg/Ignis/blob/v0.5.0/CONTRATO_VALKODE.md).
O Desktop fixa a release `v0.5.0` no Windows e no Linux x64.

- **O que é:** app de bandeja (Tauri 2 + Rust) para Windows e Linux que detecta a placa,
  baixa só o motor llama.cpp certo para ela, mede qual é o mais rápido, cai para o próximo se
  um falhar, calcula camadas na placa e contexto pela VRAM livre, e descarrega o modelo depois
  de 10 min parado. Não depende do Ollama: usa o llama-server oficial e reaproveita modelos já
  baixados pelo Ollama, Hugging Face ou LM Studio. Ainda **não tem versão para macOS**.
- **Endereço:** `http://127.0.0.1:11470` (porta configurável, lida em `"porta"` do
  `config.json` do Ignis: `~/.config/ignis/`, `~/.var/app/io.github.kaikydev1jpg.Ignis/config/ignis/`
  no Flatpak, `%APPDATA%\ignis\` no Windows). A instalação independente é local e funciona sem chave.
  O Desktop inicia `ignis-cli servir --embutido --pasta <dir> --porta 0 --pai <pid>`, usa a porta da linha `pronto`
  e autentica as chamadas com o token efêmero `IGNIS_TOKEN`. Fechar a entrada padrão encerra o motor.
- **Saúde e compatibilidade:** `GET /motor/versao` → `nome: "Ignis"`, `api: 1`, versão do
  llama.cpp e motor em uso. `api` diferente de 1 = incompatível. Sem resposta = Ignis fechado.
- **Chat:** `POST /v1/chat/completions` no formato OpenAI, com streaming SSE, `tools`,
  imagens/áudio (modelos com `mmproj`) e `reasoning_content` separado nos modelos que pensam
  (desliga com `chat_template_kwargs.enable_thinking: false`, útil no esforço `instant`).
  Cancelar = fechar a conexão. Header `X-Ignis-Requisicao` identifica o pedido.
- **Modelos:** `GET /v1/models` traz, por modelo, `ignis.carregado`, `ignis.contexto_carregado`
  (janela real da conversa), `ignis.embeddings` e `ignis.tipo` (`voz`/`transcricao`). Um modelo
  carregado por vez: pedir outro espera e troca, o que custa segundos.
- **Erros mapeados para o roteador:** 409 `ocupado` → tentar outro candidato; 502
  `motor_sem_resposta` → retry (o Ignis troca de motor sozinho); 503 `ignis_pausado`,
  `sem_motor`, `sem_modelo` → abrir o circuito e avisar a pessoa (não adianta retry); 404
  `model_not_found` → atualizar a lista de modelos; 499 `parado` → cancelado pela pessoa.
- **Métricas:** `GET /motor/estado` traz fase (`parado`/`carregando`/`pronto`/`pausado`...),
  placa (VRAM total/livre), RAM total/livre, motor em uso, modelo carregado e velocidade
  (tokens/s de leitura e geração). Uso de CPU não vem do Ignis: o Desktop mede por conta própria.
- **Como o roteador usa o Ignis:** prefere o modelo já carregado (evita troca lenta),
  descarta o Ignis quando a conversa passa de `contexto_carregado`, e escolhe o modelo pelo
  esforço: `instant` → modelo pequeno sem raciocínio; `balanced` → modelo médio (coder para
  intenção `code`); `deep`/`max` → o maior que roda na placa, mas abaixo dos provedores de nuvem
  fortes na ordem padrão.
- **Licença de voz:** o OmniVoice (voz e clonagem) é CC BY-NC 4.0, uso não comercial. O
  OpenMesh avisa isso ao oferecer voz local e também oferece **opções de voz com licença que
  permite uso comercial** (ex.: Kokoro-82M, Apache-2.0), com um interruptor "só licenças de uso
  comercial" que esconde e bloqueia as opções não comerciais.

## 7. Trava de Gastos (Hard Spending Cap) — Pro

Um disjuntor financeiro que intercepta **toda** requisição paga antes do envio.

- **Limites:** global, por provedor, por linha virtual e por requisição/tarefa. Períodos
  diário e mensal. Moeda USD ou BRL.
- **Pre-flight check:** antes de chamar uma API paga, estima o custo máximo
  (tokens de entrada + `max_tokens` de saída × preço; segundos de vídeo × preço; preço por
  ativo 3D). Se `gasto atual + reservas em aberto + custo estimado > teto`, bloqueia no
  servidor/desktop antes de bater na API externa.
- **Reserva:** o custo estimado fica reservado enquanto a requisição roda, para que
  requisições concorrentes não estourem o teto juntas. Ao terminar, a reserva é trocada pelo
  custo real.
- **Ação ao atingir o teto** (configurável):
  1. **Hard Stop:** bloqueia e mostra aviso claro ("Budget limit reached. Request blocked for safety.").
  2. **Downgrade:** rebaixa a tarefa para Mesh Go (APIs grátis ou Ignis).
- **Alertas progressivos** em 50%, 80% e 100%, na UI e na CLI.
- **Dashboard financeiro:** saldo/limite restante, gasto hoje, gasto no mês, custo médio por tarefa.
- **Tabela de preços** por modelo e por tipo de mídia (por 1M tokens, por segundo de vídeo,
  por ativo 3D, por imagem), com fonte e data de vigência de cada preço.

## 8. Observabilidade, histórico e custos

- **Modo Unificado (padrão):** mostra só o Modelo Virtual ativo + Nível de Esforço.
- **Modo Transparente / Inspetor:** mostra em tempo real o provedor e o modelo real
  (ex.: "Mesh Go → NVIDIA NIM / Qwen-Coder"), cotas restantes, saúde e latência de
  cada provedor, status (Online, Rate Limit, Sem Saldo) e, no Desktop, VRAM/RAM/CPU do Ignis.
- **Histórico de execuções:** data/hora, linha virtual, esforço, intenção, modelo real que
  respondeu, tentativas e fallbacks, motivo de cada troca, tokens de entrada e saída,
  latência, custo.
- **Relatório financeiro:** custo real em USD/BRL por requisição, dia, mês e provedor para a
  linha paga; **valor economizado** estimado para a linha gratuita/local (preço que a mesma
  chamada teria em um modelo pago de referência).
- No Core, os logs ficam no terminal e em arquivo. Histórico persistente com custos e
  economia é Pro.

## 9. API pública

Fala os dois formatos padrão do mercado, para plugar em qualquer cliente sem adaptação: o da
OpenAI (`/v1/chat/completions`) e o da Anthropic (`/v1/messages`, o que o SDK da Anthropic e o
Claude Code usam). A mesma chave serve nos dois, enviada como `Authorization: Bearer <chave>` ou
`x-api-key: <chave>`. Vale para o `om serve` local e para a chave `om-...` da nuvem.

| Rota | Descrição |
|---|---|
| `GET /v1/models` | Lista os Modelos Virtuais habilitados, com os campos dos dois formatos (`object`/`owned_by` e `type`/`display_name`). Cada item traz `openmesh.line` e `openmesh.efforts`. Opcionalmente (flag de config) lista também variantes com sufixo (`mesh-pro:max`) para clientes que só permitem escolher o modelo |
| `POST /v1/chat/completions` | Chat no formato OpenAI, com streaming SSE. Respostas sempre com `model` = ID virtual |
| `POST /v1/messages` | Chat no formato Anthropic, com streaming SSE (`message_start`, `content_block_*`, `message_delta`, `message_stop` e `ping`), tool use, imagens e `thinking`. `output_config.effort` (low/medium/high/max) e `thinking: disabled` viram nível de esforço |
| `POST /v1/messages/count_tokens` | Estimativa de tokens de entrada (formato Anthropic) |
| `POST /v1/media/jobs` | (Extensão OpenMesh) Cria job multimídia no Kanata 3.1 |
| `GET /v1/media/jobs/{id}` | Status e resultado do job |
| `GET /openmesh/status` | Saúde, latência, cotas e circuitos por provedor (Inspetor) |
| `GET /openmesh/providers` | Catálogo de provedores com a política de dados de cada um |
| `GET /openmesh/events` | Eventos ao vivo (SSE) para o dashboard |
| `GET /openmesh/usage`, `/openmesh/usage/summary` | Histórico paginado e agregados de custo/economia (Pro) |
| `GET/PUT /openmesh/budgets` | Regras e gasto da Trava de Gastos (Pro) |
| `GET/POST /openmesh/license` | Estado e ativação da licença (Pro) |

Formatos e exemplos das rotas `/openmesh/*`: [INSPECTOR_API.md](./INSPECTOR_API.md).

Erros seguem o formato de cada API (OpenAI ou Anthropic), com mensagens vindas do i18n. Quando a
conversa não cabe no contexto dos modelos por trás, a resposta avisa o cliente para compactar
(`context_length_exceeded` na OpenAI; `capability_rejected: prompt_too_long` na Anthropic).

**Nomes de modelo de outros clientes.** O campo `model` aceita os IDs virtuais e também nomes
mapeados em `server.modelAliases` (padrão: `claude-*haiku*` → Mesh Go, `claude-*` → Mesh Pro), para o Claude Code funcionar mesmo com os nomes que ele usa por padrão. A resposta
sempre traz o ID virtual.

## 10. Plataformas

### 10.1 Core (CLI)
Servidor local, configuração em arquivo (`openmesh.config.json` ou `.yaml`, segredos em
`.env`), comandos de terminal, conexão com Ignis ou Ollama já instalados (o Ignis é achado
sozinho pela porta do `config.json` dele; também dá para apontar a URL à mão). Distribuído via `npm` (e, depois, binários).

Comandos mínimos: `om serve`, `om models`, `om status`, `om logs`, `om config --lang en|pt`,
`om config set ...`, `om --about` (menção discreta ao ecossistema/app principal).

### 10.2 Desktop (Pro)
App gráfico Tauri que roda o servidor local, guarda chaves no cofre do sistema (Keychain,
Credential Manager, Secret Service) e traz o **Ignis rodando por dentro, invisível**: a pessoa
instala só o OpenMesh e nunca vê o app do Ignis. O OpenMesh empacota o `ignis-cli` (fixado numa
versão do Ignis) e roda `ignis-cli servir` em modo embutido como processo filho. A detecção de
placa e a auto-otimização (CPUs Intel/AMD, GPUs NVIDIA, AMD incluindo RX 580 8 GB, Intel) são do
próprio Ignis: o OpenMesh lê e mostra, não refaz. No macOS, enquanto o Ignis não tiver versão, a
linha local usa Ollama. Instaladores
`.exe`, `.AppImage`/`.deb` (e `.dmg` depois) com auto-update assinado pela chave do atualizador,
sem certificado pago do Windows e da Apple (D22). Funciona
100% offline após ativar a licença.

### 10.3 Web (Pro)
Conta no site, cofre de chaves criptografado (AES-256-GCM em repouso, descriptografado só em
memória durante o roteamento), perfis de roteamento, chave única `om-...` para usar em
qualquer dispositivo, dashboard completo. BYOK: a plataforma não paga tokens. Pode ter limite
justo de RPM para evitar abuso de banda.

**Conta unificada:** a mesma `LICENSE_KEY` desbloqueia Web e Desktop. O usuário pode
sincronizar perfis e travas entre os dois, ou manter tudo offline no Desktop.

## 11. Requisitos transversais

- **i18n desde o dia zero:** inglês (`en`) é o padrão de fábrica; português (`pt-BR`)
  completo. Todo texto de UI, erro de API, alerta de orçamento e descrição de esforço fica em
  `locales/en.json` e `locales/pt.json`. **Proibido texto fixo no código.** Seletor EN/PT
  visível na Web e no Desktop, troca instantânea sem perder estado; na CLI, `om config --lang`
  e detecção opcional na primeira execução.
- **Segurança:** chaves de API nunca em log, nunca em texto puro no disco (exceto o `.env`
  do Core, que é escolha explícita do usuário). Cofre do SO no Desktop, AES-256-GCM na Web.
- **Licença Pro offline-first:** ativação online uma vez, depois validação por assinatura
  Ed25519 com cache local criptografado.
- **Cross-promotion discreta:** README, `om --about` e rodapé do dashboard com o selo
  "Powered by [App Principal] Ecosystem". Licença Pro gerada automaticamente como bônus no
  checkout do App Principal.

## 12. Modelo de negócio (Open Core)

| Recurso | Core (grátis) | Pro (pagamento único) |
|---|---|---|
| Código-fonte aberto (CLI / GitHub) | Sim | Núcleo auditável |
| Roteamento básico BYOK | Sim, via arquivo/CLI | Sim, com interface visual |
| Nomes virtuais (Mesh Go, Mesh Pro, Kanata 3.1) | Sim | Sim |
| Fallback básico + circuit breaker | Sim | Sim |
| Ignis | Conexão com Ignis já instalado | Embutido e invisível, gerenciado pelo app |
| Versão Web (site + chave na nuvem) | Não | Sim |
| App Desktop 1-clique | Não (build manual) | Sim |
| Trava de Gastos | Não | Sim |
| Stateful Failover | Não | Sim |
| Dashboard de custos, cotas e histórico | Não (só logs) | Sim |
| Preço | US$ 0 | US$ 29–49 / R$ 129–179, vitalício; grátis como bônus do App Principal |

Licenças sugeridas: Core em MIT ou Apache-2.0. Ver [DECISIONS.md](./DECISIONS.md).

## 13. Divergências resolvidas entre os documentos de origem

| Tema | Antes | Agora |
|---|---|---|
| Nome do motor local | "Iglis" | **Ignis** |
| O que o Ignis usa por baixo | "Gerencia Ollama" | llama.cpp (llama-server oficial); só reaproveita modelos do Ollama |
| Plataformas do Ignis | Inclui Apple Silicon | Windows e Linux hoje; macOS ainda não |
| Nome do produto | Em aberto (NexaRouter, OmniCore, Kora...) | **OpenMesh**, CLI `openmesh` / `om` |
| Linha paga | Apex P1 Ultra, Prime X1 Pro, Titan Core 1.0... | **Mesh Pro** |
| Linha multimídia | Forma M1 Studio, Render V1 Ultra... | **Kanata 3.1** |
| Nível 4 de esforço | Omni / Estúdio (multimodal) | **Max** (potência máxima). Multimodal virou a linha Kanata 3.1 |
| Nomes PT dos níveis | Ágil, Padrão, Máximo... | Instant, Equilibrado, Profundo, Max |
| Perfis virtuais | 1 (v2), 2 (v3) | **3** (Mesh Go, Mesh Pro, Kanata 3.1) |
| Monetização | v1: só Desktop pago | v2: Web **e** Desktop no Pro, mesma licença |
| Stateful Failover e histórico | Recurso geral (v3) | Exclusivos do Pro (negócios v2); Core tem fallback básico |
