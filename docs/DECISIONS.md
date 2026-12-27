# OpenMesh — Decisões

Registro curto de decisões tomadas e das que ainda dependem do Kaiky. Agentes: **não decidam
sozinhos um item "Pendente"**. Trabalhe com a recomendação como hipótese, isolada atrás de
interface ou config, e sinalize no PR.

## Tomadas

| # | Decisão | Origem |
|---|---|---|
| D0 | Motor local se chama **Ignis** (os documentos antigos diziam "Iglis") | Kaiky |
| D1 | Nomes oficiais: OpenMesh, CLI `openmesh`/`om`; modelos Mesh Go, Mesh Pro, Kanata 3.1; esforços instant/balanced/deep/max | Identidade oficial |
| D2 | Open Core: Core (CLI, servidor, fallback básico) grátis; Pro (Web + Desktop, Trava de Gastos, Stateful Failover, histórico/custos, Ignis embutido) com licença vitalícia | Modelo de negócios v2 |
| D6 | Stack: TypeScript + pnpm/Turborepo, Hono, Drizzle (SQLite + Postgres), React/Vite, Tauri 2 | Este plano (ver ARCHITECTURE.md) |
| D7 | Inglês é o idioma padrão; PT-BR completo; nada de texto fixo no código | Complemento i18n |
| D8 | Docs de planejamento em PT-BR; código, identificadores, commits e comentários em inglês | Este plano |
| D3 | Contrato do Ignis: API local compatível com OpenAI em `127.0.0.1:11470` + rotas `/motor/*` (saúde em `/motor/versao`, métricas em `/motor/estado`), API versão 1. Resumo em SPEC.md 6.1 | Repositório do Ignis (`CONTRATO_VALKODE.md`) |
| D13 | O Ignis roda **por dentro do OpenMesh Desktop, invisível** (`ignis-cli servir` embutido como sidecar); a pessoa não instala o Ignis separado. Mudanças necessárias no Ignis são pedidas por prompt ao chat do Ignis | Kaiky |
| D14 | Voz local: avisar a licença não comercial do OmniVoice e oferecer opções de uso comercial, com interruptor "só uso comercial" | Kaiky |
| D15 | A API do OpenMesh (local e chave `om-...` da nuvem) fala os dois formatos padrão: OpenAI (`/v1/chat/completions`) e Anthropic (`/v1/messages`), com a chave em `Authorization: Bearer` ou `x-api-key`, para plugar em qualquer cliente, inclusive o Claude Code | Kaiky |
| D16 | Nomes `claude-*` são mapeados para modelos virtuais por `server.modelAliases` (padrão: Haiku → Mesh Go, o resto → Mesh Pro); a resposta sempre mostra o nome virtual | Este plano (F1-13) |
| D17 | Levantamento de provedores aplicado sem esperar decisão: presets pagos no Mesh Pro, presets grátis extras no Mesh Go, política de dados por provedor com o interruptor "só provedores que não treinam com meus dados", e Bedrock/Vertex/Azure na Etapa 3. Tudo dentro das 3 etapas | Kaiky |
| D18 | O esforço resolvido chega a cada adaptador e vira o controle nativo do provedor, só nos modelos que têm um: `reasoning_effort` na OpenAI (low/medium/high), `output_config.effort` na Anthropic (low/medium/high/max), `thinkingLevel` no Gemini 3 (LOW/HIGH). Documentos (PDF, texto) entram no contrato como parte própria: o provedor que lê recebe o arquivo, o que não lê recebe o texto ou um aviso. `strict` das ferramentas e do JSON Schema também fazem parte do contrato | Este plano (PR de contrato da Etapa 1) |
| D19 | Modelos virtuais renomeados para nomes curtos: **Mesh Go** (`mesh-go`, antes Modal M1.0 Pro), **Mesh Pro** (`mesh-pro`, antes Titan T1 Ultra) e **Mesh S1** (`mesh-s1`, antes Studio V1 Max). "Max" ficou de fora para não confundir com o esforço `max`. Os IDs antigos continuam funcionando como apelido nas requisições, na config e nas configurações salvas do Desktop | Kaiky |
| D20 | Contrato do Motor Pro e da API do Inspetor (#58): rotas `/openmesh/status`, `/providers`, `/events` (SSE), `/usage`, `/usage/summary`, `/budgets` e `/license`, tipos em `contracts/inspector.ts` e exemplos em [INSPECTOR_API.md](./INSPECTOR_API.md). Política de dados por preset (`training` sim/não/depende, `prototypeOnly`, `termsUrl`) com o interruptor `privacy.noTraining`, que só deixa passar `training: "no"` e os locais. Com o Stateful Failover ligado, chamadas de ferramenta só vão para o cliente inteiras | Este plano (#58) |
| D21 | Licença Pro (#58): o servidor da nuvem emite a chave `OM-...` (só o hash fica no banco) e, a cada ativação, um token JWS EdDSA (Ed25519) preso ao aparelho, nas rotas `POST /v1/licenses/activate` e `/v1/licenses/refresh`. O app guarda o token cifrado com AES-256-GCM (chave derivada do aparelho) e valida offline; checa online a cada 24 h só para pegar revogação. A chave privada fica só no ambiente do servidor; a pública vai no app. A Trava de Gastos serializa checagem e reserva num mutex do processo e limita o `max_tokens` ao que o orçamento ainda paga, então o teto é rígido | Este plano (#58) |
| D22 | Sem certificado pago de assinatura: o Desktop sai sem Authenticode no Windows e com assinatura ad hoc no macOS, e a pessoa passa pelo aviso do sistema na primeira instalação. O auto-update continua assinado pela chave gratuita do atualizador do Tauri. Os certificados do Windows e da Apple ficam opcionais no workflow, para usar se um dia valer a pena | Kaiky |
| D23 | A linha de mídia (imagem, vídeo, 3D e voz) passa a se chamar **Kanata 3.1** (`kanata-3.1`). Kanata (彼方) é "o além, o horizonte" em japonês: a linha que vai além do texto. Sem sufixo, para não confundir com o Mesh Pro. `mesh-s1` e `studio-v1-max` continuam como apelidos; travas de gastos salvas com o id antigo seguem valendo. Mesh Go e Mesh Pro não mudam | Kaiky |
| D4 | Pagamento pela **Stripe**: Stripe Checkout (pagamento único) e webhook assinado que emite a licença Pro na conta da pessoa e a cancela num reembolso total ou numa disputa perdida. Sem Lemon Squeezy | Kaiky |
| D5 | Nuvem na **Cloudflare**: um Worker (Hono) serve o site e a API, com banco D1 e login por Better Auth (e-mail e senha). Domínio da Hostinger apontado para o Worker. Web e Desktop usam a mesma conta e sincronizam só perfis de roteamento, travas de gastos e o interruptor de privacidade. Fora da Etapa 3: cofre de chaves na nuvem, gateway `om-` na nuvem, Bedrock/Vertex/Azure e sync completo | Kaiky |
| D24 | Kanata 3.1 faz vídeo e 3D por um agregador só, o **fal.ai** (fila em `queue.fal.run`), com a chave da pessoa em Provedores. Padrões: Kling 2.6 Pro para vídeo e Tripo 3D h3.1 para 3D; qualquer modelo do fal pode ser pedido pelo id | Kaiky |
| D25 | **Otimizar o PC** (Catálogo, só no Windows): interruptor desligado de fábrica que fecha outros apps para sobrar RAM para o modelo. A pessoa vê e escolhe a lista antes; com ele ligado, os apps escolhidos fecham de novo quando um modelo local começa a carregar. Nunca fecha o que está conectado ao OpenMesh, nada dentro da pasta do Windows, serviços ou apps de administrador, e deixa aberto o app que ainda mostra uma janela depois do pedido para fechar | Kaiky |
| D26 | **Motor próprio para placas AMD Polaris (RX 400 e RX 500) no Windows:** o instalador leva duas bibliotecas do mesmo llama.cpp, compiladas com `apps/desktop/scripts/polaris-engine.patch`, e o Ignis só as usa nessas placas, junto com a fila principal da placa. Mais espaço livre na placa, contexto menor e adivinhação de palavras (MTP) foram medidos na RX 580 e ficaram de fora. Outras placas continuam com o motor oficial: há relato de que a fila principal deixa a RX 6600 mais lenta | Kaiky (velocidade) / medido no PC dele |
| D27 | **Vídeo em modelos locais:** o ffmpeg não vai no instalador. No Windows, o Ignis baixa a compilação LGPL 3 do projeto BtbN/FFmpeg-Builds (83 MB, SHA-256 fixo) na primeira vez que abre um modelo com visão. O endereço é de uma compilação de fim de mês, que o projeto mantém por dois anos: troque-o antes de novembro de 2028. Se o download falhar, o modelo abre sem vídeo e tenta de novo na próxima vez | Kaiky (vídeo) / forma de baixar: Claude |

## Pendentes

| # | Pergunta | Recomendação | Bloqueia |
|---|---|---|---|
| D9 | Onde mora o código Pro (`packages/pro-features`, `packages/ui`, `apps/*`): neste repo público com licença comercial, ou num repo privado separado | Este repo, com licença comercial nas pastas Pro (modelo usado por vários projetos open core); mais simples para os dois agentes | Nada até a Etapa 2 |
| D10 | Licença do Core: MIT ou Apache-2.0 | Apache-2.0 (inclui concessão de patentes) | Fim da Etapa 1 |
| D11 | Nome do "App Principal" para o selo de cross-promotion e o bônus de licença | — | Etapa 3 (usar placeholder até lá) |
| D12 | Este repositório é **público**. O SPEC inclui preços e estratégia comercial. Manter público? | Manter (preço vai estar na landing de qualquer jeito) | — |
