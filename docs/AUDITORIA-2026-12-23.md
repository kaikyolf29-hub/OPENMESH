# Auditoria OpenMesh + Ignis de 23/12/2026

Resposta ao pedido "OpenMesh + Ignis embutido, auditoria e implementação" (revisão de 23/12, com os anexos de 17/12, 18/12 e o da API). Requisitos repetidos estão em uma linha só. Motor embarcado: Ignis 8dd0e16 com `apps/desktop/scripts/ignis-runtime.patch` e llama.cpp b12271.

**Estados:** *feito agora* entrou nesta revisão; *já existia* foi conferido no código e nos testes; *falta a placa* precisa rodar na RX 580; *fora* não será feito, com o motivo.

## Medições desta revisão

Processador Xeon de 4 núcleos a 2,1 GHz, 16 GB, sem placa, llama.cpp b12271 oficial. Não valem como números da RX 580.

| Medida | Antes | Depois |
|---|---|---|
| Recarregar o Qwen3 4B Q4_K_M | 27,3 a 27,4 s | 5,5 a 5,6 s |
| Primeira carga do Qwen3 4B nesta máquina | 27,4 s | 27,9 s |
| Carregar o DeepSeek R1 Distill 1.5B | recusado: "Geração de 48 tokens sem texto" | 4,2 a 4,6 s nas recargas |
| Primeiro byte do chat com um worker de mídia que não responde | 3.061 ms | 65 ms |
| Limite do cache de conversas na RAM | 8.192 MiB | 2.482 MiB nesta máquina |

O motor sozinho leva cerca de 5 s para abrir o Qwen3 4B. O resto era a conferência de SHA-256 do arquivo inteiro e cinco gerações de teste, repetidas a cada carga (o modelo sai da memória depois de 10 minutos parado).

**b13637 contra b12271** (llama-bench, 3 rodadas alternadas de 2 repetições, mediana em tokens/s):

| Modelo | Leitura b12271 | Leitura b13637 | Escrita b12271 | Escrita b13637 |
|---|---|---|---|---|
| Qwen3 4B Q4_K_M | 71,6 | 69,5 | 7,1 | 6,6 |
| Qwen3 0.6B Q8_0 | 589,0 | 565,5 | 40,3 | 54,2 |

O 0.6B variou de 39,5 a 53,8 na mesma versão, então a diferença de escrita dele não é conclusiva. Sem ganho claro na CPU e sem medida na RX 580, o b12271 continua.

## Matriz

| ID | Origem | Requisito | Onde | Estado |
|---|---|---|---|---|
| I1 | §1 | Inventário de versões e integração | este arquivo, `ignis-source.mjs` | feito agora |
| E1 | §2 | Motor filho em loopback, porta dinâmica, vínculo com o pai | `apps/desktop/src-tauri/src`, `packages/cli/src/engine.ts` | já existia |
| E2 | §2 | Instalação limpa em Windows e Linux, vcrt ao lado do executável | `.github/workflows/desktop-publish.yml` | já existia |
| E3 | §2 | Publicar, consumir de outro cliente, reiniciar, revogar | `tooling/server-smoke.mjs`, `publication.test.ts` | já existia |
| E4 | §2 | Fluxo completo no instalador com a placa real | roteiro em `docs/SERVER.md` | falta a placa |
| E5 | §2, B | Explicar a falha do motor sem anunciar GPU parada | `prontidao.rs` | já existia |
| P1 | B | Provar geração real antes de anunciar pronto | `prontidao.rs` | já existia, agora sem repetir o que não mudou |
| P2 | B | Invalidar a prova quando algo muda | `Memory` em `prontidao.rs` | feito agora |
| P3 | §4, C | Modelos que sempre raciocinam | `written` em `prontidao.rs` | feito agora (eram recusados) |
| P4 | §3, 9 | Margem de RAM para o sistema em 16 GB | `cache_conversas_mb` em `budget.rs` | feito agora |
| P5 | §3 | CPU contra Vulkan, camadas, VRAM e tempos na RX 580 | `tooling/profile-matrix.mjs` | falta a placa |
| P6 | §3, 1 | Trocar o llama.cpp por b13636/b13637 | tabela acima | 0.4.2 usa o b13435, por causa de P8 (o b13637 não tem pacote ROCm para Linux) |
| P7 | §3 | KV FP8, matrizes pequenas e indexador no Vulkan | motor novo | falta a placa; depende de P6 |
| P8 | §3, 2 | Auto-ajuste MoE | `Experts` em `prontidao.rs` | 0.4.2: botão Modo dividido no Catálogo, com o ajuste automático do b13435 |
| A1 | §4, C | Argumentos de ferramenta validados, execução única | `tool-contract.ts` | já existia |
| A2 | §4, C | Raciocínio separado, modos anunciados por modelo | `published.ts` | já existia |
| A3 | §4 | Várias respostas em um pedido | `tool-contract.ts` | feito agora: 400 antes da fila |
| A4 | §4 | Cliente desconectado libera a fila | `device-queue.ts` | já existia |
| A5 | §4 | Pedido de texto preso por outro serviço | `published.ts` | feito agora |
| A6 | 7 | Tupla fechada de dois números | `ignisSchema` | já existia |
| K1 | API | Um modelo, seleção ou catálogo inteiro por chave; revogar | `published.ts` | já existia |
| K2 | API, 8 | Jobs de imagem, vídeo e 3D por escopo, com idempotência | `publication-jobs.ts` | já existia |
| K3 | 3 | Cache de prompts em disco | `--cache-disk` | fora: guarda conversas privadas em disco |
| X1 | §5 | Basalt 0.11.0 | nenhum | fora: só NVIDIA, sem placa para validar |
| X2 | §6, 4 | DFlash2, MTP, ternários, Qwen4 35B | nenhum | fora: experimental. O 35B abre pelo Modo dividido (0.4.2), lendo parte do SSD com 16 GB de RAM |
| X3 | D, 6 | CUDA, ROCm, Intel Arc, DGX Spark | nenhum | fora: sem o hardware |
| X4 | API 4 | MiniMax M4 na nuvem | nenhum | fora: não melhora o desempenho local |

## Voltar atrás

Reinstale a versão anterior. Os modelos, as chaves e as configurações ficam onde estão. O arquivo novo, `prontidao.json`, é ignorado por ela. Para refazer só a verificação de um modelo, apague esse arquivo com o OpenMesh fechado.
