# OpenMesh Desktop

Para abrir a prévia bilíngue no navegador, rode `pnpm install` e `pnpm build` na raiz e depois
`pnpm --filter @openmesh/desktop dev`. A prévia identifica os dados de exemplo. Use o seletor de
idioma e o botão de tema no topo para conferir os componentes nas quatro combinações.

Para gerar o app nativo, use Node.js 26 ou superior, o Rust estável e os pré-requisitos do Tauri.
Rode `pnpm build`, `pnpm --filter @openmesh/desktop sidecars` e
`pnpm --filter @openmesh/desktop tauri build` na raiz. O script compila a CLI do Ignis a
partir do commit fixado em `scripts/build-sidecars.mjs` para Windows e Linux x64. No Windows,
instale os redistribuíveis do Visual C++ pelo instalador do Visual Studio para empacotar as DLLs.
No macOS, o app se conecta ao Ollama local. Os pacotes
de teste saem em `apps/desktop/src-tauri/target/release/bundle/`.

No Windows, o mesmo comando compila duas bibliotecas do llama.cpp para placas AMD Polaris (RX 400 e
RX 500), da versão fixada no manifesto do Ignis e com `scripts/polaris-engine.patch`. Precisa das
ferramentas de C++ do Visual Studio com CMake e, sem a variável `VULKAN_SDK`, baixa o Vulkan SDK (278 MB).
O resultado fica em `apps/desktop/.polaris-engine/`. O Ignis só usa essas bibliotecas nessas placas. Ao
trocar a versão do llama.cpp, confira se o patch ainda aplica.

No Windows e Linux, abra o app e selecione **Preparar motor local** na primeira execução. O Ignis
baixa o motor e o modelo de teste. Na tela **Conectar**, gere e copie a chave do Core. O endereço
padrão é `http://127.0.0.1:11471`. A tela mostra os exemplos dos clientes.

A aba **Ignis** reúne as telas Placa, Modelos, Voz, Motor e Status do mesmo motor que o Desktop
usa para inferência. **Publicar API** abre a tela para escolher quais modelos instalados uma
chave pode usar. Ative a rede privada nessa tela para compartilhar a publicação pela LAN ou VPN.

No Windows, **Otimizar o PC**, no Catálogo, fecha outros apps para sobrar RAM para o modelo:

- Ligar abre a lista, com a RAM de cada app. Nada fecha antes de **Fechar os marcados**.
- Vêm marcados os apps com janela e o que o Windows deixa rodando (Widgets, Edge sem janela, Xbox
  Game Bar, Vincular ao Celular). Terminais, acesso remoto e os outros em segundo plano vêm
  desmarcados. A escolha fica salva.
- O app que está conectado às portas do OpenMesh nunca fecha, nem o que o abriu. Quem já se
  conectou antes vem desmarcado. Até algum app usar o OpenMesh, nenhum app com janela vem marcado,
  porque qualquer um pode ser o principal.
- Com o interruptor ligado, os apps marcados fecham de novo quando um modelo local começa a
  carregar.
- O fechamento é o mesmo do X da janela. Depois de 8 segundos, o app que ainda mostra uma janela
  continua aberto, e o que foi para a bandeja é encerrado.

O arquivo `settings.json` na pasta local do OpenMesh guarda referências para o cofre do sistema.
O último evento de recuperação de sidecar fica em `sidecar-recovery.log`, com hora, componente e resultado. Os erros do Ignis, inclusive o motivo de um modelo não abrir, ficam em `ignis/ignis.log`. A execução anterior fica em `ignis/ignis.old.log`. No Windows a pasta é `%LOCALAPPDATA%\io.openmesh.desktop`.

## Distribuição

O workflow **Desktop release** usa a `main` e publica a release completa depois que todas as
plataformas terminam. Ele não precisa de certificado pago. Só a chave do atualizador do Tauri é
obrigatória: a variável do repositório `OPENMESH_UPDATER_PUBKEY` e os segredos
`TAURI_SIGNING_PRIVATE_KEY` e `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Guarde uma cópia da chave
privada: sem ela, quem já instalou não recebe atualizações.

As assinaturas do sistema são opcionais. Cada grupo fica desligado quando está vazio e precisa de
todos os valores quando é usado:

- Windows: `WINDOWS_CERTIFICATE` e `WINDOWS_CERTIFICATE_PASSWORD`, com a variável opcional
  `OPENMESH_WINDOWS_TIMESTAMP_URL` para o serviço RFC 3161.
- macOS: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
  `APPLE_TEAM_ID` e `APPLE_PASSWORD`. Sem eles, o app sai com assinatura ad hoc.
- Linux: `LINUX_GPG_PRIVATE_KEY` e, se a chave tiver senha, `LINUX_GPG_PASSPHRASE`.

O atualizador verifica assinaturas do Tauri no instalador NSIS, no aplicativo do macOS e no AppImage.
Com a chave GPG, o workflow também distribui assinaturas do AppImage e do `.deb`. A atualização do
`.deb` usa uma nova instalação do pacote pelo gerenciador de pacotes do sistema. O workflow
**Desktop release check** gera os pacotes sem certificado em cada PR que muda essa configuração.

### Primeira instalação sem certificado

- **Windows:** o SmartScreen avisa que o editor é desconhecido. Clique em **Mais informações** e
  depois em **Executar assim mesmo**. Com o Smart App Control ligado no Windows 11, o sistema
  bloqueia apps sem assinatura e não deixa liberar um app só.
- **macOS:** abra o app uma vez, vá em **Ajustes do Sistema**, **Privacidade e Segurança**, e
  clique em **Abrir mesmo assim**.
- As atualizações seguintes chegam pelo atualizador do app, sem esses avisos.
