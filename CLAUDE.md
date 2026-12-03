# CLAUDE.md

As regras compartilhadas deste repositório estão em `AGENTS.md` e valem integralmente para o
Claude. Elas são importadas abaixo:

@AGENTS.md

## Notas específicas do Claude

- Você normalmente roda num container na nuvem, **sem** acesso à máquina do Kaiky, ao Ignis
  ou a GPU. Priorize as issues `agent:claude`: contratos, roteador, resiliência, normalização
  entre OpenAI/Anthropic/Gemini, Trava de Gastos, Stateful Failover, banco, servidor da nuvem,
  testes E2E e revisão de PRs do Codex.
- Para o que depende de hardware ou do Ignis, use mocks e fixtures e deixe o teste real para
  uma issue `agent:codex`.
- Se a sessão impuser um nome de branch (ex.: `claude/project-thread-...`), use-o e ponha o
  ID da tarefa no título do PR, como manda a seção 4 do AGENTS.md.
- Use `gh api` para labels, comentários e issues (claim e liberação de tarefas).
- Ao revisar um PR do Codex: foque em correção, aderência aos contratos, i18n e segredos.
  Comente; não faça push no branch dele.
