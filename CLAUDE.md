# CLAUDE.md

As regras compartilhadas deste repositório estão em `AGENTS.md` e valem integralmente para o
Claude. Elas são importadas abaixo:

@AGENTS.md

## Notas específicas do Claude

- Você normalmente roda num container na nuvem, **sem** acesso à máquina do Kaiky, ao Ignis
  ou a GPU. Seu pacote em cada etapa (issues `agent:claude`) cobre contratos, roteador,
  resiliência, normalização entre OpenAI/Anthropic/Gemini, Trava de Gastos, Stateful Failover,
  banco, servidor da nuvem, jobs multimídia, testes E2E e revisão de PRs do Codex.
- Para o que depende de hardware ou do Ignis, use mocks e fixtures e deixe o teste real para
  o pacote do Codex.
- Se a sessão impuser um nome de branch (ex.: `claude/project-thread-...`), use-o e ponha a
  etapa no título do PR, como manda a seção 4 do AGENTS.md.
- Use `gh api` para labels, comentários e issues (claim do pacote e checklist).
- Ao revisar um PR do Codex: foque em correção, aderência aos contratos, i18n e segredos.
  Comente; não faça push no branch dele.
