# OpenMesh Server 0.4.6

O computador que hospeda o OpenMesh mantém os modelos, o Ignis e as credenciais dos executores. O cliente guarda a URL e uma chave por conexão. Comece com um perfil local vazio. Desktop e servidor compartilham a API de publicação, com perfis independentes. Para executar os dois na mesma máquina escolha portas diferentes.

## Primeiro uso

Instale Node.js 22.12 ou posterior. Extraia o arquivo do seu sistema e arquitetura em uma pasta nova. Confira o SHA-256 do pacote antes de instalar. A CLI, o Ignis 0.5.1 e os exemplos estão no pacote. Os motores e os pesos são instalados durante a preparação. Reserve espaço e confirme as licenças dos modelos.

No terminal da pasta extraída, use `./om` no Linux ou `.\om.cmd` no PowerShell no lugar de `om` abaixo. A pasta de dados padrão é `~/.openmesh-server`. Para escolher outra, defina `OPENMESH_HOME` com o mesmo caminho absoluto em todos os terminais. Use uma pasta privada, com modo 0700 no Linux.

```sh
om server start
```

Em outro terminal, sob a mesma conta e no mesmo perfil, rode os comandos abaixo. A preparação instala motores e pode baixar um modelo de teste. Espere a conclusão em status. Liste o catálogo e escolha um ID para baixar ou reutilize um GGUF em um caminho que continuará disponível.

```sh
om server prepare
om server status
om server catalog
om server download ID
om server cancel ID
om server import "/models/Qwen3-0.6B-Q8_0.gguf"
om server list
om server load arquivo/Qwen3-0.6B-Q8_0 4096
om server publish arquivo/Qwen3-0.6B-Q8_0
```

O último comando mostra a chave uma vez. Execute-o em um terminal privado, sem gravar a saída. Guarde a chave em um cofre. Em caso de perda, revogue e gere outra. A API aceita `Authorization: Bearer` ou `x-api-key`. Use a URL completa terminada em /v1. Nunca acrescente a chave à URL.

| Comando após `om server` | Efeito |
| --- | --- |
| `prepare speech`, `prepare commercial-speech`, `prepare transcription`, `prepare image` | Prepara uma família do Ignis. Confira a situação em `status` e aguarde o ID aparecer em `list`. |
| `publish ID1 ID2` | Escopo fixo. Só aparecem os IDs disponíveis dessa lista. |
| `publish all-local` | Inclui modelos locais atuais e futuros. Um adaptador marcado externo exige o seu ID explícito. |
| `publish all-local external/video` | Habilita também o serviço pago indicado, sem fallback. |
| `grants` e `revoke UUID` | Lista escopos sem segredos e invalida a chave indicada. Novas chamadas passam a receber 401. |
| `engine VARIANTE` e `engine auto` | Define a preferência persistente do Ignis. Confira a variante carregada, as camadas e o dispositivo em status após a inferência. |
| `unload`, `remove ID` | Descarrega o motor ou remove o modelo do catálogo. A remoção pode apagar um peso gerenciado pelo Ignis. |
| `stop` | Encerra o servidor em primeiro plano. Para serviços, use o gerenciador do sistema. |

O status inclui sistema, CPU, aceleradores detectados, motores, RAM e VRAM quando informadas pelo Ignis. `list` mostra disponibilidade, motivos, licenças e velocidades medidas pelo motor. Valor ausente significa não medido. Em modo manual, o servidor confere a variante carregada antes de encaminhar texto e embeddings. Se a variante divergir, a solicitação é recusada. Use `engine auto` para devolver a escolha ao Ignis. Antes de aceitar uma medição confirme `engine.motor.backend`, `engine.modelo.camadas_na_placa` e os avisos. O teste do pacote falha se o dispositivo efetivo divergir. Confirme a licença do peso antes de expô-lo a terceiros.

## Windows sem sessão gráfica

Extraia em `C:\Program Files\OpenMeshServer` e instale o Node.js para todos os usuários em Program Files. Em PowerShell elevado, revise e execute `.\support\install-windows.ps1`. A tarefa OpenMeshServer inicia com o Windows usando a conta Serviço Local. O script restringe a pasta de dados. Para administrar no mesmo PowerShell elevado, configure `$env:OPENMESH_HOME = "$env:ProgramData\OpenMesh\Server"` e rode `.\om.cmd server status`. Use pesos legíveis pelo Serviço Local e caminhos de disco locais. Para encerrar ou remover a tarefa use `Stop-ScheduledTask -TaskName OpenMeshServer` e `Unregister-ScheduledTask -TaskName OpenMeshServer`. O perfil fica preservado. Não execute simultaneamente a tarefa e o processo de primeiro plano no mesmo perfil.

## Linux e máquina de nuvem nova

Escolha o pacote Linux x64 ou ARM64. Use uma distribuição com glibc compatível, Node.js no PATH do serviço, certificados de CA e drivers apropriados. Uma imagem Ubuntu 24.04 com Node.js 24 em /usr/bin é uma opção. Para NVIDIA verifique o driver com `nvidia-smi`. Use o grupo render ou video segundo a permissão do dispositivo. Mantenha apenas SSH restrito à administração durante a configuração. Rode a partir da pasta do pacote.

```sh
sudo useradd --system --user-group --home-dir /var/lib/openmesh --shell /usr/sbin/nologin openmesh
sudo install -d /opt/openmesh
sudo cp -a . /opt/openmesh/
sudo install -m 0644 support/openmesh.service /etc/systemd/system/openmesh.service
sudo systemctl daemon-reload
sudo systemctl enable --now openmesh
sudo -u openmesh env OPENMESH_HOME=/var/lib/openmesh /opt/openmesh/om server status
```

Use o mesmo prefixo `sudo -u openmesh env OPENMESH_HOME=/var/lib/openmesh /opt/openmesh/om server` para preparar, importar e publicar. O systemd cria o perfil em /var/lib/openmesh. Use `systemctl status openmesh` e `journalctl -u openmesh` para diagnosticar. Confira o catálogo após reiniciar. A arquitetura ARM64 foi preparada para CPU e para os motores listados pelo Ignis. A validação de CUDA no DGX Spark depende do hardware.

## Rede e nuvem

O padrão é `http://127.0.0.1:11473/v1`. Para usar uma VPN, selecione o IPv4 privado da interface do servidor em `server.json` dentro do perfil, por exemplo `{"host":"100.90.80.70","port":11473}`. Reinicie e restrinja o firewall aos clientes autorizados. O endereço precisa existir na máquina. Não exponha a porta de administração, o Ignis ou a porta 11471. A administração usa socket local e requer acesso de escrita ao perfil.

Para HTTPS em uma VM, mantenha o servidor em loopback. Aponte um domínio seu para a VM, instale Caddy 2 e use o arquivo `support/Caddyfile` em uma instalação dedicada. Substitua `{$OPENMESH_DOMAIN}` pelo domínio real. Valide com `caddy validate --config /etc/caddy/Caddyfile` e recarregue o Caddy. Libere TCP 80 e 443 para o proxy. Use `https://seu-dominio/v1` no cliente com a mesma chave. O proxy encaminha somente /v1/*. Evite registrar cabeçalhos ou corpos das requisições. Uma chamada sem chave a /v1/models deve retornar 401. Repita com o cliente abaixo para obter o catálogo. A CI usa certificado interno confiado apenas pelo cliente de teste.

## Publicação pelo Desktop

Abra Publicar, selecione os modelos ou marque todos os locais e gere a chave. Um executor pago exige seleção individual mesmo com a opção de todos os locais. Copie a configuração no momento da geração. O campo models é uma fotografia dos IDs disponíveis. Se allLocal for verdadeiro, faça a descoberta de novo a cada conexão. Para desativar um cliente, revogue sua chave. Os outros clientes conservam os trabalhos e downloads quando uma chave é revogada.

O Desktop no Windows e Linux aceita um arquivo opcional publication.json ao lado de settings.json na pasta local do aplicativo (no Windows, %LOCALAPPDATA%\io.openmesh.desktop). Use os campos devices, modelMemoryMiB e executors do exemplo abaixo. A interface controla a rede e as chaves. Reinicie o Desktop após editar o arquivo. Mantenha o arquivo sob controle do operador e nunca inclua segredos no JSON. Para serviços externos o Desktop exige Pro ativo e keyEnv com prefixo OPENMESH_EXECUTOR_ na sessão que inicia o aplicativo. Use limites de gasto do próprio fornecedor. Um adaptador direto não informa preço nem oferece garantia de teto de gastos do roteador.

## Configuração e executores

Exemplo opcional de `server.json` no perfil. Ajuste os limites ao equipamento e remova os executores não instalados. Reinicie após editar.

```json
{
  "host": "127.0.0.1",
  "port": 11473,
  "devices": { "ignis": { "slots": 1, "depth": 8, "memoryMiB": 7000 } },
  "executors": [
    { "id": "local/mesh", "name": "Mesh", "kind": "3d", "url": "http://127.0.0.1:8101/execute", "device": "ignis", "memoryMiB": 5500, "requiresImage": true }
  ]
}
```

Use o mesmo nome de dispositivo para disputar a mesma fila. Cada fila tem, por padrão, uma vaga e oito pedidos em espera. A reserva em MiB usa a estimativa do Ignis, substituível por ID em `modelMemoryMiB`, ou o valor do executor. É controle de admissão. O consumo efetivo depende do motor. Falhas de capacidade podem retornar 429, 503 ou estado failed no job. Os trabalhos ficam em memória por até uma hora, com 256 registros, 64 MiB por resultado e 256 MiB de resultados no total. Reiniciar encerra trabalhos e descarta resultados. Cancelar interrompe a espera e a conexão. Um executor sem cancelamento individual pode concluir o cálculo por conta própria.

O adaptador HTTP local espera GET /health e POST no caminho fixo configurado. O corpo contém kind, prompt opcional e inputs opcional com uma imagem data URL JPEG ou PNG. A resposta deve ser binária em PNG, MP4 ou GLB 2.0 independente. Para um serviço pago compatível use URL HTTPS, ID com prefixo `external/` e `keyEnv` com o **nome** da variável de ambiente do serviço. O servidor envia uma credencial Bearer somente ao destino configurado. Não há conversão automática para serviços de terceiros com outro protocolo. Custos desconhecidos têm preço nulo. Uma chamada externa pode gerar despesas.

Para ComfyUI, defina a URL local, como `http://127.0.0.1:8188`, e adicione `comfy` ao executor com `workflow` contendo o grafo exportado no formato API, `imageNode`, `promptNode` opcional e `outputNode` como IDs de nós em texto. Use um grafo confiável que receba inputs.image e opcionalmente inputs.text. O nó final deve emitir `3d` (SaveGLB), images, files, videos ou mesh com um descritor de arquivo do tipo output. Confira os pesos, nós personalizados, licença e formato com o grafo instalado. O cliente não envia o grafo.

Para inspecionar a disponibilidade, use `om server list` ou atualize a lista no Desktop. Os códigos de indisponibilidade distinguem arquivo, formato, licença, dependências, credencial, motor, acelerador e memória. Apenas modelos executáveis aparecem na descoberta. Os campos backend e profiles mostram a variante carregada e as velocidades medidas quando disponíveis. O campo quality informa a configuração do cache KV e o contexto carregado. Não atribuímos nota de qualidade a modelos sem medição. Use engine.velocidade em status para separar leitura e geração. Em geração de imagem e áudio síncronos, Server-Timing registra o tempo até os cabeçalhos, sem fila. Para a duração completa, meça até consumir o corpo. Em jobs, duration_ms cobre o tempo de execução.

## Clientes

No cliente, configure OPENMESH_URL e OPENMESH_API_KEY no ambiente, sem registrar a chave. O exemplo requer apenas Node.js. Quando houver mais de uma opção compatível, configure OPENMESH_MODEL com o ID completo.

```sh
node support/client.mjs list
node support/client.mjs chat "Olá"
node support/client.mjs tool
node support/client.mjs mesh foto.png resultado.glb
node support/client.mjs resume ID outro.glb
node support/client.mjs cancel ID
```

Use Ctrl+C para interromper um stream. Para mídia, anote o ID e use cancel ou resume com a mesma chave. Se houver mais de uma opção compatível, defina `OPENMESH_MODEL` com o ID completo. Por segurança, o exemplo só seleciona modelo pago quando o ID é explícito. O cliente separa texto e argumentos de ferramenta e não executa as ferramentas. Consulte openmesh-provider.json para Responses, Messages, embeddings e áudio. O suporte de ferramentas, resumo, raciocínio e saída estruturada depende do modelo. Guarde URL e referência de chave por conexão. Faça GET /v1/models novamente na reconexão. Filtre por openmesh.kind, capabilities e endpoints. Sem metadados, reconheça mesh-go e mesh-pro como chat antigo. Mantenha kanata-3.1 na conexão do roteador iniciada por `om serve`. O Valkode antigo filtra por prefixo. Para 3D o cliente precisa implementar jobs, mesmo que já fale chat OpenAI.

## Atualizar e reverter

Pare o serviço, faça uma cópia privada do perfil com permissões preservadas e mantenha o pacote anterior. Confira o hash do pacote novo, extraia em outro diretório e troque a pasta dos binários com o serviço parado. No Windows conserve o caminho da tarefa. Inicie, confira status, modelos e uma inferência. Para voltar, pare, recoloque os binários anteriores e restaure o perfil compatível. Revogue de novo quaisquer chaves que uma cópia antiga possa ter reativado. A versão 0.2.1 só oferece publicação no Desktop. Para voltar a ela, desligue a tarefa ou a unidade e reinstale o Desktop anterior. Os perfis são independentes.

## Reproduzir pelo repositório

Com Node.js 24, Rust e Corepack, rode `corepack pnpm install --frozen-lockfile`, `corepack pnpm exec turbo run build --filter=@openmesh/cli...` e `node tooling/package-server.mjs CAMINHO_DE_SAIDA`. No Windows use as ferramentas de compilação MSVC. Consulte .github/workflows/publication.yml para os comandos de verificação e instalação limpa. O Desktop usa Node.js 26 para gerar o sidecar. Consulte .github/workflows/desktop-publish.yml.

Referências de implementação em [ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes), [Caddy](https://caddyserver.com/docs/automatic-https), [systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) e [Agendador de Tarefas](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtaskprincipal).

## Prontidão local, ferramentas e recuperação em 0.3.2

O OpenMesh compila o Ignis fixado com o patch de prontidão em `apps/desktop/scripts/ignis-runtime.patch`. O motor de distribuição é o llama.cpp b13895 desde a 0.4.5. No Linux com ROCm continua o b13435, porque o llama.cpp parou de publicar esse pacote. Quem atualiza baixa o motor novo na primeira abertura, e o antigo só é apagado depois que o novo funciona. A montagem usa uma pasta diferente por revisão e hash do patch. O diretório do motor deve manter juntos os binários da mesma distribuição.

`server publish` define a autorização. No catálogo publicado, um GGUF ainda sem teste na instância atual tem `state=pending` e `ready=false`. Use `server load ID 4096` para pré-aquecer. O primeiro pedido de inferência também passa pelo teste. O inventário não inicia todos os modelos só porque uma chave permite usá-los.

Desde a 0.4.4, `POST /v1/chat/completions` da API publicada entrega ao motor local os ajustes `chat_template_kwargs`, `dry_*`, `logit_bias`, `min_p`, `repeat_last_n`, `repeat_penalty`, `top_k`, `typical_p` e `xtc_*`. Uma resposta que chega a `max_tokens` no meio de uma chamada de ferramenta termina com `finish_reason: "length"` e sem a chamada. Aumente `max_tokens` e peça de novo.

Um modelo com visão precisa do arquivo mmproj. O download do Hugging Face pelo Desktop traz o arquivo junto. Num GGUF importado, o Ignis usa o mmproj da mesma pasta quando só um serve no modelo. No Modo dividido, a visão roda no processador.

Um modelo com visão também recebe vídeo quando há ffmpeg: a lista mostra `video` em `input_formats`. Envie `{"type":"input_video","input_video":{"data":"<base64>"}}` numa parte da mensagem. No Windows, o Ignis baixa o ffmpeg (83 MB) na primeira vez que abre um modelo com visão; no Linux, usa o do sistema. O pedido inteiro pode ter até 64 MB. Provedores de nuvem recebem uma nota no lugar do vídeo.

1. Comece com um cliente, contexto 2048 ou 4096 e o perfil automático. Observe memória e contexto efetivo em `server status`. Só suba para 8192 ou 16384 depois de medir a folga do sistema. O plano estima o custo e rejeita modelos que não cabem. O tamanho em disco, a memória residente, o cache e os buffers da placa são medidas diferentes.
2. O administrador local recebe `readiness` em `load`. A impressão inclui hashes do executável, pesos e bibliotecas observadas no processo, dispositivos, driver quando conhecido, contexto, paralelismo, KV, camadas e opções de especialistas. A cada recarga há uma geração real nova, em fluxo, que prova o contexto e as camadas daquela carga. Os hashes e as capacidades (ferramentas, raciocínio ligado e desligado) ficam em `ignis/dados/prontidao.json` e são refeitos quando muda o motor, uma biblioteca, o peso, a placa, o driver, o cache KV ou as opções de especialistas. Apague esse arquivo para repetir a verificação completa. A leitura de catálogo não reprocessa o GGUF inteiro. Alterações de data e tamanho invalidam os arquivos em uso. Descarregue o motor antes de substituir arquivos. No Windows e Linux use o pacote completo. Verifique `llama-server --list-devices` diretamente nessa pasta quando uma placa desaparecer.
3. Uma chamada limitada a 48 tokens, outra com SSE e uma função local simulada verificam um modelo de conversa. O teste não executa ações. `openmesh.tools` só fica verdadeiro se a função retornou argumentos válidos. Modelos de embeddings passam por um vetor real. Confira `openmesh.reasoning_modes` por modelo carregado. Peça `off` ou `on` apenas quando anunciado. Uma incompatibilidade retorna 400 com os modos aceitos. Confira o cabeçalho `x-openmesh-reasoning`. O esforço baixo não substitui silenciosamente o modo desligado.
4. `server restore ID` recupera o último perfil aprovado desse modelo na sessão e testa novamente antes de uso. Arquivos do motor não são restaurados por esse comando. Para desfazer uma troca de versão, pare o serviço, volte ao binário anterior com seu diretório de configurações e carregue o modelo de novo. Não reproduza uma ação externa sem conhecer o resultado anterior.
5. Para testar um motor MoE com suporte declarado em `--help`, fixe primeiro a variante com `server engine VARIANTE` e use `server experts ID '{"auto_fit":true}'` ou um pedido manual, por exemplo `server experts ID '{"cpu_layers":8,"cpu_share":0.5}'`. As demais opções são `cache_mib` e `tensor_cpu` com `per_layer_token_embd` ou `ffn_.*_exps`. Use `{}` para limpar. A escolha é local à sessão, modelo e variante. O ajuste automático puro rejeita regras de tensor ou distribuição manual conflitantes. Não misture bibliotecas de versões diferentes. O cache de prompts em disco permanece desligado no pacote estável.
6. As conversas anteriores guardadas na RAM (`--cache-ram`) usam no máximo um quarto da memória que sobra depois do modelo e de 1 GiB de folga, até 8 GiB. Com menos de 256 MiB o recurso fica desligado. O padrão do llama.cpp é 8 GiB em qualquer computador.
7. Pedidos de texto não consultam os executores de mídia. `GET /v1/models` consulta todos ao mesmo tempo. Em Chat, `n` maior que 1 recebe 400 antes da fila.

### Modo dividido (modelos MoE maiores que a placa)

No Desktop, abra Catálogo > Neste computador e ligue **Modo dividido** no modelo. Só aparece em modelos de especialistas. **Contexto alto** pede 98.304 tokens; sem ele, o contexto é de até 32.768.

- As camadas e a conversa ficam na placa, com os especialistas mais usados num cache que o llama.cpp dimensiona pela memória livre (`--moe-cache-fit`). Os outros especialistas ficam na RAM, e o que não couber é lido do SSD, mais devagar. O arquivo do modelo é o mesmo, então a compressão não muda. A conversa guardada usa 8 bits (KV q8_0).
- Vale para qualquer placa com Vulkan, CUDA ou ROCm. Se o modelo inteiro couber na placa, o modo não muda nada.
- O motor recusa quando os especialistas passam de seis vezes a RAM livre e avisa quando passam da RAM livre. Cada conversa guarda de 4 a 16 pontos de retorno, conforme a RAM livre, para uma conversa nova não reler o sistema e as ferramentas.
- Pela API do Ignis: `POST /motor/modelos/opcoes` com `{"id":"ID","dividir":true,"contexto":98304}`. Guarda sem carregar e vale na próxima carga.
- Publicar não muda: mesmo ID, mesma chave, mesmas rotas. `openmesh.limits.context` informa o contexto que o modelo abre. O primeiro pedido carrega o modelo, e um texto longo leva minutos para ser lido: o servidor espera o começo da resposta por até 10 minutos.
- Medido na RX 580 8 GB com 16 GB de RAM no Windows, Qwen4 35B-A3B em 4 bits (UD-IQ4_XS), contexto de 98304 e pedido de 7 mil tokens: entrada de 114 tokens/s, saída de 9,9 em código e 11 em texto. Na 0.4.2 eram 85, 4,5 e 5. Sem medida na RX 6600.

### Um modelo chama outro (imagem e voz)

Desde a 0.4.6, o modelo de conversa em uso chama outros modelos do computador para o que ele não faz. Quem executa é o OpenMesh: o cliente não muda nada e nunca recebe essas chamadas.

- O OpenMesh acrescenta três ferramentas ao pedido: `openmesh_create_image` (Z-Image Turbo), `openmesh_speak` (OmniVoice ou Chatterbox) e `openmesh_download_model`. Elas só entram quando o modelo passou no teste de ferramentas (`openmesh.tools`).
- O resultado chega no texto da resposta como imagem ou link em Markdown, em `GET /v1/media/files/NOME`. O nome aleatório é a permissão, então o endereço abre sem a chave. Os arquivos ficam na pasta `created` do perfil e não são apagados sozinhos.
- A resposta termina quando o arquivo fica pronto, sem reabrir o modelo de conversa só para avisar. Ele continua apenas quando ainda tem trabalho a fazer com o arquivo.
- Para gerar uma imagem, o Ignis tira da placa o modelo de conversa parado. Depois o OpenMesh fecha o modelo de imagem, e o próximo pedido recarrega a conversa. A voz só faz essa troca com menos de 3000 MB livres na placa.
- Enquanto trabalha, o servidor envia um ponto de raciocínio (`reasoning_content`) a cada 15 segundos para a conexão não cair.
- Se o modelo não está instalado, o de conversa diz o nome, o tamanho e a licença e pergunta se pode baixar. O servidor recusa o download até o usuário escrever algo depois da pergunta.
- Downloads e modelos fora da chave só valem para pedidos feitos no próprio computador. Um cliente remoto usa apenas os modelos da chave dele. Um proxy na mesma máquina precisa enviar `X-Forwarded-For`, como fazem o Caddy e o Tailscale.
- No roteador (11471), as ferramentas entram só em pedidos que já trazem `tools`, porque nem todo provedor aceita.
- Ficam de fora os pedidos com `tool_choice` diferente de `auto`, com saída em JSON ou com `max_tokens` menor que 300. Use `"tool_choice": "none"` para desligar num pedido.

### Histórico de ferramentas e resposta

A partir de 0.3.3, o adaptador Ignis pede ao motor a contagem de tokens. Em `POST /v1/chat/completions` com `stream: true`, envie `"stream_options":{"include_usage":true}` para receber um evento de uso com `choices: []` antes de `[DONE]`. Os campos `prompt_tokens`, `completion_tokens` e `total_tokens` vêm da medição retornada pelo motor. Se o provedor não informar a contagem ou se o fluxo for interrompido, trate a medição como indisponível.

Em Chat e Responses, `arguments` contém uma string JSON cujo valor é um objeto. Em Messages, `input` é o objeto. Não codifique duas vezes. Um erro do cliente retorna 400 e o campo. O servidor mantém juntas as partes por índice e confere IDs e esquema antes de liberar uma chamada. Um JSON de saída incompleto falha como saída do provedor. Para reconexão, preserve `X-Session-Id` e `X-Request-Id` ou `Idempotency-Key`. A proteção de chamadas é por identidade, sessão, pedido e ID da função, durante uma hora no processo, com limite de 8192 IDs. Armazene também o resultado de cada ação no cliente. Uma nova geração pode produzir um novo ID. O servidor não concede permissões MCP.

A verificação cobre os tipos, propriedades, listas, tuplas, limites e referências locais usados nos exemplos. Expressões regulares e referências externas não são executadas. O adaptador Ignis representa a tupla fechada de dois números por itens numéricos com mínimo e máximo iguais a dois, e valida a resposta contra o schema original. Outros formatos dependem do template e da gramática do motor.

### Cliente Fornalha e mídia

No envio direto para `POST /v1/media/jobs`, crie uma `Idempotency-Key` de 1 a 128 caracteres ASCII visíveis. Se perder a resposta, reenvie o mesmo corpo validado com a mesma chave de acesso e de idempotência. O servidor devolve o ID original, inclusive se o worker estiver temporariamente indisponível. Alterar o corpo gera 409. O prazo é de até uma hora após terminar e vale até revogação ou reinício, o que acontecer primeiro. Persista o ID para consultar e baixar. Cancelar ou revogar não autoriza repetir ações no worker.

O campo `stage` registra fila, geração, validação ou resultado terminal. Uma entrada aceita no máximo uma referência PNG ou JPEG inline com até 8 milhões de caracteres. Declare `resolution` de 512, 1024 ou 1536 apenas se a configuração fixa do worker 3D já gera nesse perfil. Use IDs diferentes para resoluções diferentes. O TripoSR de demonstração não anuncia essas resoluções. Em `invalid_output`, verifique se o arquivo é válido e autônomo. Em `executor_timeout`, verifique fila e carga. Em `executor_failed`, examine localmente o worker. O endpoint do worker nunca é devolvido ao cliente.

### Regressões fora da máquina de desenvolvimento

Em uma máquina de teste autorizada, execute `node tooling/profile-matrix.mjs device CAMINHO_LLAMA_SERVER Vulkan0 MODELO SHA256 CAMINHO_TEST_BACKEND_OPS LIGHTNING_INDEXER`. Substitua o operador por `FLASH_ATTN_EXT` ou `MUL_MAT` somente onde o recurso existir. O verificador não baixa arquivos. Compare o hash, o dispositivo enumerado e as flags de cada build.

Para uma instância privada em loopback com chaves descartáveis, defina `OPENMESH_URL` com o sufixo `/v1`, `OPENMESH_API_KEY` e `OPENMESH_SECOND_KEY`. Rode `node tooling/profile-matrix.mjs single MODELO 5 0`. Para as modalidades `occupied`, `active` e `save`, use uma instância de laboratório do llama-server com quatro slots, prefixo sintético e diretório de salvamento temporário. Os testes de slots exigem a API privada do laboratório. Nunca publique essa API na rede. O último argumento controla repetições de um trecho sintético. Ajuste pelo total de tokens realmente reportado. Compare mediana, p95, vazão por cliente e respostas. A correção da resposta de cada cliente é obrigatória. Faça o teste de autorização de chaves e jobs na API OpenMesh.
