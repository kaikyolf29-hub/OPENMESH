# OpenMesh Server 0.3.1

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
