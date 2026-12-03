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
3. **Ignis**, o motor de IA local do projeto (modelos locais via Ollama, GGUF e runtimes otimizados).

O cliente (um app estilo ChatGPT/Claude Code, um terminal, qualquer ferramenta compatível
com a API da OpenAI) enxerga só o nome do Modelo Virtual e o Nível de Esforço. A troca de
provedor, o fallback e o encadeamento multimodal acontecem por trás.

OpenMesh existe em três formas, que compartilham o mesmo núcleo:

| Forma | O que é | Camada comercial |
|---|---|---|
| **CLI / servidor local** (`openmesh`, alias `om`) | Servidor HTTP local compatível com OpenAI, configurado por arquivo | Core (grátis, open source) |
| **Desktop** (Win/macOS/Linux) | App gráfico com instalador 1-clique, Ignis embutido, dashboard | Pro (licença vitalícia) |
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
| Gratuita & Local | **Modal M1.0 Pro** | `modal-m1.0-pro` | APIs gratuitas + Ignis | Não precisa (custo zero) |
| Paga / Frontier | **Titan T1 Ultra** | `titan-t1-ultra` | Chaves pagas do usuário: OpenAI, Anthropic, Gemini | Trava de Gastos |
| Multimídia, Vídeo & 3D | **Studio V1 Max** | `studio-v1-max` | Meshy AI, Tripo 3D, Rodin, Luma, Higgsfield, Runway, Kling, Sora, Flux, ElevenLabs, Suno/Udio etc. | Trava de Gastos + custo por ativo |

Comportamento por linha:

- **Modal M1.0 Pro** alterna entre provedores gratuitos e o Ignis conforme a tarefa e as cotas
  restantes. É também o destino do *downgrade* quando a Trava de Gastos dispara.
- **Titan T1 Ultra** segue a ordem de prioridade do usuário ou um roteamento por
  especialidade (ex.: Claude para código, Gemini para contexto longo, GPT para raciocínio
  geral). Quando um provedor pago fica sem saldo ou cota no meio da tarefa, o histórico e o
  estado passam para o próximo provedor pago sem quebrar o fluxo (Stateful Failover, seção 6).
- **Studio V1 Max** trabalha com **jobs assíncronos** (não streaming de tokens): recebe o
  pedido, aciona o provedor, acompanha a fila de renderização e devolve arquivo/URL. Com
  permissão do usuário, redireciona para um provedor equivalente (ex.: Meshy → Tripo) se o
  principal cair ou ficar sem crédito.
- **Modo direto (travar modelo):** o usuário pode desligar o roteamento automático e fixar um
  modelo real específico naquele momento.

O Ignis participa da linha gratuita e também serve de **fallback offline de emergência**
para qualquer linha de texto quando a internet cai ou todas as APIs pagas ficam sem saldo.

## 4. Níveis de Esforço

O nome do modelo fica fixo. O usuário controla a profundidade pelo esforço, que decide quais
modelos e quantas etapas/agentes são acionados.

| Nível | ID técnico | EN (padrão) | PT-BR | Uso |
|---|---|---|---|---|
| 1 | `instant` | Instant | Instant (tooltip: "Instantâneo") | Respostas rápidas, modelos leves (Ignis ou APIs de baixa latência) |
| 2 | `balanced` | Balanced | Equilibrado | Uso diário, equilíbrio entre velocidade, custo e qualidade |
| 3 | `deep` | Deep | Profundo | Raciocínio pesado, arquitetura, revisão, subagentes |
| 4 | `max` | Max | Max (mantido em inglês) | Potência máxima, encadeamento completo com os modelos mais fortes |

Os níveis valem para as três linhas. Na Studio V1 Max eles mapeiam para níveis de qualidade
e duração da geração.

**Como o esforço chega pela API** (ordem de precedência, da maior para a menor):

1. Header `X-OpenMesh-Effort: deep`
2. Campo `reasoning_effort` do corpo da requisição (mapeado: `low`→`instant`, `medium`→`balanced`, `high`→`deep`; valores do OpenMesh também aceitos)
3. Sufixo no ID do modelo: `modal-m1.0-pro:deep`
4. Esforço padrão do perfil de roteamento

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
  2. **Downgrade:** rebaixa a tarefa para Modal M1.0 Pro (APIs grátis ou Ignis).
- **Alertas progressivos** em 50%, 80% e 100%, na UI e na CLI.
- **Dashboard financeiro:** saldo/limite restante, gasto hoje, gasto no mês, custo médio por tarefa.
- **Tabela de preços** por modelo e por tipo de mídia (por 1M tokens, por segundo de vídeo,
  por ativo 3D, por imagem), com fonte e data de vigência de cada preço.

## 8. Observabilidade, histórico e custos

- **Modo Unificado (padrão):** mostra só o Modelo Virtual ativo + Nível de Esforço.
- **Modo Transparente / Inspetor:** mostra em tempo real o provedor e o modelo real
  (ex.: "Modal M1.0 Pro → NVIDIA NIM / Qwen-Coder"), cotas restantes, saúde e latência de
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

Compatível com a especificação da OpenAI, para plugar em qualquer cliente sem adaptação.

| Rota | Descrição |
|---|---|
| `GET /v1/models` | Lista os Modelos Virtuais habilitados. Cada item traz `openmesh.line` e `openmesh.efforts`. Opcionalmente (flag de config) lista também variantes com sufixo (`titan-t1-ultra:max`) para clientes que só permitem escolher o modelo |
| `POST /v1/chat/completions` | Chat, com streaming SSE. Respostas sempre com `model` = ID virtual |
| `POST /v1/media/jobs` | (Extensão OpenMesh) Cria job multimídia na Studio V1 Max |
| `GET /v1/media/jobs/{id}` | Status e resultado do job |
| `GET /openmesh/status` | Saúde, cotas e circuitos por provedor (Inspetor) |
| `GET /openmesh/usage` | Histórico e custos (Pro) |

Erros seguem o formato de erro da OpenAI, com mensagens vindas do i18n.

## 10. Plataformas

### 10.1 Core (CLI)
Servidor local, configuração em arquivo (`openmesh.config.json` ou `.yaml`, segredos em
`.env`), comandos de terminal, conexão **manual** com Ignis ou Ollama já instalados
(apontando a URL local). Distribuído via `npm` (e, depois, binários).

Comandos mínimos: `om serve`, `om models`, `om status`, `om logs`, `om config --lang en|pt`,
`om config set ...`, `om --about` (menção discreta ao ecossistema/app principal).

### 10.2 Desktop (Pro)
App gráfico Tauri que roda o servidor local, guarda chaves no cofre do sistema (Keychain,
Credential Manager, Secret Service), traz o **Ignis embutido** e auto-configura o hardware
detectado: CPUs Intel/AMD, GPUs NVIDIA, AMD (incluindo 8 GB como RX 580), Intel Arc e Apple
Silicon. Instaladores assinados `.exe`, `.dmg`, `.AppImage`/`.deb` com auto-update. Funciona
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
| Nomes virtuais (Modal, Titan, Studio) | Sim | Sim |
| Fallback básico + circuit breaker | Sim | Sim |
| Ignis | Conexão manual (externo) | Embutido e auto-otimizado |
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
| Nome do produto | Em aberto (NexaRouter, OmniCore, Kora...) | **OpenMesh**, CLI `openmesh` / `om` |
| Linha paga | Apex P1 Ultra, Prime X1 Pro, Titan Core 1.0... | **Titan T1 Ultra** |
| Linha multimídia | Forma M1 Studio, Render V1 Ultra... | **Studio V1 Max** |
| Nível 4 de esforço | Omni / Estúdio (multimodal) | **Max** (potência máxima). Multimodal virou a linha Studio V1 Max |
| Nomes PT dos níveis | Ágil, Padrão, Máximo... | Instant, Equilibrado, Profundo, Max |
| Perfis virtuais | 1 (v2), 2 (v3) | **3** (Modal, Titan, Studio) |
| Monetização | v1: só Desktop pago | v2: Web **e** Desktop no Pro, mesma licença |
| Stateful Failover e histórico | Recurso geral (v3) | Exclusivos do Pro (negócios v2); Core tem fallback básico |
