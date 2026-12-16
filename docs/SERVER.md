# OpenMesh Server 0.3.0

Use Node.js 22.12 ou posterior. Extraia o pacote em uma pasta nova e execute `om server start` nela. No Linux, use `./om`. No PowerShell, use `.\om.cmd`. O processo inicia o Ignis em um endereço local privado. O perfil fica em `~/.openmesh-server`. Se preferir, aponte OPENMESH_HOME para um diretório privado do usuário do serviço.

Em outro terminal, com a mesma conta e perfil, execute `om server prepare`, confira `om server status` e aguarde a conclusão. Para usar um arquivo existente, execute `om server import caminho.gguf`. Veja os IDs com `om server list`. Gere uma chave com `om server publish ID` ou `om server publish all-local`. Guarde o campo key em um cofre e use baseURL com essa chave. A chave só aparece na criação.

Use `om server grants`, `om server revoke UUID` e `om server stop` para administrar a publicação. O comando `om serve` continua iniciando o roteador existente.
