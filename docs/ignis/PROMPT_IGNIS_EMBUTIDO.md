# Prompt para o chat do Ignis: modo embutido para o OpenMesh

> Cole o bloco abaixo no chat que trabalha no repositório do Ignis
> (`kaikydev1-jpg/Ignis`). Ele descreve o que o OpenMesh precisa do Ignis.
> No OpenMesh, isto é usado na Etapa 2 (pacote do Codex, issue #59). Pode mandar antes: a
> Etapa 1 não depende disto.

---

Contexto: o OpenMesh (repositório `kaikyolf29-hub/OPENMESH`) é um roteador de IA que junta APIs
gratuitas, chaves pagas do usuário e o Ignis sob poucos "modelos virtuais". No OpenMesh Desktop
(Tauri 2), o Ignis vai rodar **por dentro, invisível**: a pessoa instala só o OpenMesh e nunca vê
o app, a bandeja ou a janela do Ignis. O OpenMesh vai empacotar o `ignis-cli` como sidecar
(binário fixado numa tag do Ignis) e rodar `ignis-cli servir`. Para isso funcionar bem, preciso
destas mudanças no Ignis, mantendo a API versão 1 compatível (só campos e opções novas):

1. **Modo embutido no `ignis-cli servir`** (flags ou variáveis de ambiente, como preferir):
   - `--pasta <dir>`: pasta de dados própria (hoje já existe `IGNIS_HOME`; formalizar como opção
     suportada e documentada, não só para testes).
   - `--porta <n>` e `--porta 0` (porta livre escolhida pelo sistema). Ao ficar pronto, imprimir
     **uma linha JSON no stdout**, por exemplo `{"ignis":"pronto","porta":51234,"api":1}`, para o
     processo pai saber a porta sem ler arquivo.
   - `--embutido`: desliga o atualizador próprio (quem atualiza o Ignis embutido é o OpenMesh,
     trocando o binário), desliga "abrir com o computador", não mexe no `config.json` do Ignis
     instalado normalmente e não aparece na bandeja.
   - Encerrar sozinho quando o processo pai morrer (stdin fechado ou PID do pai sumiu), liberando
     a placa e os llama-server filhos.
   - Opcional: `--token <segredo>` exigindo `Authorization: Bearer` em todas as rotas, para que
     outros programas do computador não usem a instância embutida.
2. **Não baixar modelos duas vezes:** se a pessoa também tiver o Ignis instalado normalmente,
   a instância embutida deve enxergar os modelos da pasta do Ignis instalado como mais uma fonte
   (do mesmo jeito que já faz com Ollama, Hugging Face e LM Studio), sem apagar nada lá.
3. **Convivência:** se o Ignis normal estiver aberto ao mesmo tempo, as duas instâncias não podem
   brigar pela porta nem estourar a VRAM. Confirmar que o orçamento de memória usa a VRAM livre
   medida na hora do carregamento e documentar o comportamento.
4. **Métricas ao vivo em `GET /motor/estado`:** VRAM livre atualizada (não só a da detecção),
   RAM livre, e **uso de CPU** dos processos do motor (llama-server, tts-server, whisper-server),
   para o painel do OpenMesh.
5. **Voz com licença que permite uso comercial:** hoje a voz é o OmniVoice (CC BY-NC 4.0, uso
   não comercial). Adicionar ao menos um modelo de voz de uso comercial como opção em
   `/motor/audio/preparar` e `/v1/audio/speech`. Candidato: **Kokoro-82M** (Apache-2.0, tem porte
   para ggml/kokoro.cpp com GGUF). Para clonagem de voz com uso comercial, avaliar o
   **Chatterbox** da Resemble AI (MIT). Conferir a licença atual de cada um antes de fixar.
   - Expor o campo `uso_comercial` por modelo de voz (já existe em `/motor/audio`) também na
     lista de vozes e em `/v1/models` (`ignis.uso_comercial`).
   - Configuração `somente_uso_comercial: true` em `/motor/config`, que faz o Ignis recusar
     modelos não comerciais com um erro claro (`code: "licenca_nao_comercial"`).
6. Atualizar `CONTRATO_VALKODE.md` (contrato da API) com tudo isso e manter os testes, fmt,
   clippy e CI verdes no Windows e no Linux, como sempre.

---
