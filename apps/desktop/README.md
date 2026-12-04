# OpenMesh Desktop

Para abrir a prévia bilíngue no navegador, rode `pnpm install` e `pnpm build` na raiz e depois
`pnpm --filter @openmesh/desktop dev`. A prévia identifica os dados de exemplo. Use o seletor de
idioma e o botão de tema no topo para conferir os componentes nas quatro combinações.

Para gerar o app nativo, use Node.js 26 ou superior, o Rust estável e os pré-requisitos do Tauri.
Rode `pnpm build`, `pnpm --filter @openmesh/desktop sidecars` e
`pnpm --filter @openmesh/desktop tauri build` na raiz. O script verifica o SHA-256 dos arquivos
do Ignis 0.5.0 para Windows e Linux x64. No macOS, o app se conecta ao Ollama local. Os pacotes
de teste saem em `apps/desktop/src-tauri/target/release/bundle/`.

No Windows e Linux, abra o app e selecione **Preparar motor local** na primeira execução. O Ignis
baixa o motor e o modelo de teste. Na tela **Conectar**, gere e copie a chave do Core. O endereço
padrão é `http://127.0.0.1:11471`. A tela mostra os exemplos dos clientes.

O arquivo `settings.json` na pasta local do OpenMesh guarda referências para o cofre do sistema.
O último evento de recuperação de sidecar fica em `sidecar-recovery.log`, com hora, componente e resultado.

## Distribuição

O workflow **Signed Desktop release** usa a `main` e publica a release completa depois que todas as
plataformas terminam. Defina `OPENMESH_UPDATER_PUBKEY` como variável do repositório. Configure os
segredos `TAURI_SIGNING_PRIVATE_KEY` e `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` do Tauri, os segredos
`WINDOWS_CERTIFICATE` e `WINDOWS_CERTIFICATE_PASSWORD`, os segredos de assinatura e notarização
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_TEAM_ID`, `APPLE_PASSWORD`, e o par `LINUX_GPG_PRIVATE_KEY` e `LINUX_GPG_PASSPHRASE`.
Use a variável opcional `OPENMESH_WINDOWS_TIMESTAMP_URL` para configurar o serviço RFC 3161.

O atualizador verifica assinaturas do Tauri no instalador NSIS, no aplicativo do macOS e no AppImage.
No Linux, o workflow também distribui assinaturas GPG do AppImage e do `.deb`. A atualização do
`.deb` usa uma nova instalação do pacote pelo gerenciador de pacotes do sistema.
