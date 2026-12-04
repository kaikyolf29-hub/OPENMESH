# AGENTS.md — Regras do repositório OpenMesh

Este arquivo vale para **todos** os agentes (OpenAI Codex, Claude e qualquer outro) e para
humanos. O Codex lê este arquivo diretamente; o `CLAUDE.md` importa este arquivo.
Dois agentes trabalham aqui **ao mesmo tempo**, então as regras de coordenação abaixo não são
opcionais.

## 1. Leia antes de começar

1. [docs/SPEC.md](docs/SPEC.md): o que o produto faz. Nomes e IDs ali são oficiais.
2. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): stack, pastas, contratos, esquema de dados.
3. [docs/ROADMAP.md](docs/ROADMAP.md): as 3 etapas e o pacote de cada agente.
4. [docs/DECISIONS.md](docs/DECISIONS.md): o que já foi decidido e o que ainda está pendente.

## 2. Nomes que nunca mudam

- Produto **OpenMesh**; CLI `openmesh` e `om`.
- Motor local **Ignis**. Nunca escreva "Iglis" (era um erro nos documentos antigos).
- Modelos virtuais: `modal-m1.0-pro` (Modal M1.0 Pro), `titan-t1-ultra` (Titan T1 Ultra),
  `studio-v1-max` (Studio V1 Max).
- Esforços: `instant`, `balanced`, `deep`, `max`.

## 3. Fonte da verdade do trabalho: issues do GitHub

O trabalho está em **3 etapas** (milestones). Cada etapa tem **2 issues grandes ("pacotes")**:
uma do Codex e uma do Claude, com uma checklist de entregas. Um pacote é feito numa sessão
longa, em ordem, e não é picado em issues menores (isso gasta limite à toa). Labels:

| Label | Significado |
|---|---|
| `agent:codex` | Pacote do Codex (máquina local, Ignis, hardware, Tauri, instaladores, UI) |
| `agent:claude` | Pacote do Claude (núcleo lógico, roteador, failover, orçamento, banco, servidor, testes, revisão) |
| `claimed:codex` / `claimed:claude` | Pacote pego por esse agente |
| `blocked` | Esperando outro pacote ou uma decisão |
| `needs-decision` | Depende de um item pendente em DECISIONS.md |
| `contract-change` | PR muda `packages/core/src/contracts` |

**Não edite o ROADMAP para marcar status.** Status vive nas issues.

### Como pegar um pacote

1. Pegue o pacote **do seu agente** na etapa atual (a menor milestone com issue aberta). Não
   pegue o pacote do outro agente, a menos que o Kaiky peça.
2. Adicione o label `claimed:<você>` e comente:
   `Claimed by <Codex|Claude>. Branch: <nome-do-branch>`.
3. Releia os comentários da issue. Se outro agente comentou um claim **antes** do seu,
   remova seu label, comente que está liberando e avise o Kaiky.
4. Abra um **PR em rascunho cedo** (logo no primeiro commit). Assim o outro agente vê o que
   está em andamento.
5. Um pacote pode ter **mais de um PR** quando um bloco precisa entrar na `main` antes (ex.: a
   fundação da Etapa 1, que destrava o Codex). Cada PR usa `Part of #<n>`; o último usa
   `Closes #<n>`. Marque os itens da checklist da issue conforme entram na `main`.
6. Se travar, comente na issue o que falta e o estado do branch, e continue nos itens que não
   dependem do bloqueio.

## 4. Branches, commits e PRs

- **Branch:** `<agente>/<etapa>-<slug>`, por exemplo `codex/E1-free-providers-cli` ou
  `claude/E1-foundation`. Se o ambiente impuser um nome de branch, use o imposto e
  coloque o ID da tarefa no título do PR.
- **Base:** sempre `main`. Nunca faça push direto na `main`. Nunca reescreva histórico de um
  branch que não é seu.
- **Commits:** Conventional Commits em inglês (`feat(core): add circuit breaker`).
- **Título do PR:** `[E1] Add foundation: monorepo, i18n, contracts, config`.
- **Corpo do PR:** use o template; inclua `Closes #<n>`, o que mudou, como testou, e qualquer
  desvio do plano.
- **Escopo:** um PR = um bloco coerente do seu pacote. Achou algo fora do pacote? Comente na
  issue do pacote em vez de abrir issues pequenas.
- **Merge:** cada agente faz o merge (squash) **do próprio PR** quando: o CI está verde, a
  revisão automática do outro agente terminou sem apontamentos abertos e não há conflito com a
  `main`. Nunca faça merge do PR do outro agente. PR com label `needs-decision` ou
  `contract-change` espera o OK do Kaiky. O Kaiky pode fazer merge de qualquer PR a qualquer hora.
- **Revisão cruzada:** quando possível, o Claude revisa PRs do Codex e o Codex revisa PRs do
  Claude. Comentário de revisão é sugestão; quem decide é o Kaiky.

## 5. Evitando conflito entre agentes

- **Contratos primeiro.** `packages/core/src/contracts/` é a fronteira entre tarefas
  paralelas. Mudar um contrato exige PR próprio com label `contract-change`, pequeno, que
  entra antes do código que depende dele. Não mude contrato "de carona" dentro de outra tarefa.
- **Fique na sua pasta.** Cada tarefa toca o pacote/pasta dela. Se precisar mexer no pacote de
  outra tarefa em andamento, comente na issue dela antes.
- **Locales** (`packages/i18n/locales/*.json`): adicione chaves apenas no namespace da sua
  feature (`router.*`, `cli.*`, `budget.*`...), sem ponto dentro de uma chave (o ponto separa
  níveis: use `virtualModel.modal`, não `virtualModel.modal-m1.0-pro`), mantenha a ordem alfabética das chaves e
  adicione sempre em `en.json` **e** `pt.json` no mesmo commit. Em conflito de merge, mantenha
  as duas versões.
- **`pnpm-lock.yaml`**: em conflito, não edite à mão; faça merge da `main` e rode `pnpm install`.
- **Atualize seu branch** com a `main` (merge, não rebase em branch compartilhado) antes de
  pedir revisão.

## 6. Regras de código

- **TypeScript strict.** Sem `any` sem justificativa em comentário.
- **Sem texto fixo.** Toda string visível ao usuário (UI, CLI, mensagens de erro de API,
  alertas de orçamento, descrições de esforço) vem de `packages/i18n` via `t()`. Inglês é o
  padrão. Logs internos de depuração podem ser em inglês fixo.
- **Core não importa Pro.** `packages/core` e `packages/cli` nunca importam de
  `packages/pro-features`, `packages/db`, `packages/ui` ou `apps/*`. O Pro entra pelos hooks.
- **Dinheiro em micros inteiros** (`cost_micros`), nunca float.
- **Segredos:** nunca em log, nunca em fixture commitada, nunca em texto puro no disco do
  Desktop/Web. Use o redator do logger. Chaves reais só via variáveis de ambiente locais.
- **APIs de terceiros mudam:** antes de implementar um adaptador ou preço, confira a
  documentação oficial atual e cite a URL num comentário ou no PR.
- **Testes:** toda tarefa entrega testes (Vitest). Nada de pular, desativar ou marcar teste
  como `skip` para deixar o CI verde.
- **Comentários e identificadores em inglês.** Docs de planejamento em PT-BR.

## 7. Comandos

Valem depois da fundação da Etapa 1 (scaffold do monorepo):

```bash
pnpm install          # dependências
pnpm lint             # Biome + regra de i18n
pnpm typecheck
pnpm test             # Vitest
pnpm build
pnpm --filter @openmesh/core test   # um pacote só
```

Rode `lint`, `typecheck` e `test` do pacote afetado antes de marcar o PR como pronto.

- Pacotes internos exportam `dist/` (rode `pnpm build` antes do `typecheck`/`test` de um pacote
  que depende de outro; o Turborepo já faz isso nos comandos da raiz).
- `pnpm lint` roda o Biome e `tooling/check-i18n.mjs` (texto fixo em JSX, `console.*` e
  `process.stdout/stderr.write`). Exceção deliberada: comentário `i18n-ignore` na linha ou na
  linha de cima.
- Config de exemplo: `openmesh.config.example.json` + `.env.example` na raiz. Porta padrão do
  servidor local: **11471** (o Ignis usa 11470).

## 8. Quando parar e perguntar

Pare e comente na issue (marcando `needs-decision`) em vez de adivinhar quando:
- a tarefa depende de um item **Pendente** em DECISIONS.md;
- a spec é ambígua de um jeito que muda comportamento visível ao usuário;
- você precisaria mudar um contrato, o esquema do banco ou a estrutura de pastas.

## 9. Notas específicas do Codex

- Você roda na máquina do Kaiky, com acesso a hardware real, ao Ignis e a ferramentas locais.
  Seu pacote em cada etapa cobre: provedores grátis, Ignis, CLI, telas de UI, Tauri, sidecars,
  instaladores, assinatura de código, provedores de mídia e testes com chaves reais.
- Ao testar com chaves reais ou hardware, descreva no PR o ambiente usado (SO, CPU/GPU,
  versão do Ignis) sem colar nenhuma chave.
- Plugins e skills que o Kaiky habilitar para você podem ser usados livremente, desde que o
  resultado siga estas regras (i18n, testes, checklist do pacote).
