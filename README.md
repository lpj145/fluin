# Fluin

Editor visual de grafos de conhecimento (ideias e decisões) com um modo de apresentação que
percorre o grafo nó a nó — inclusive mergulhando em apresentações aninhadas e voltando delas.

```
fluin/
├── web/       # app (Vue 3 + TypeScript + Vite, renderização em <canvas>)
└── backend/   # API em Rust (Axum + SQLite) que guarda os projetos e serve o app em produção
```

## Rodando em desenvolvimento

```sh
# terminal 1 — API em http://127.0.0.1:3000 (cria backend/fluin.db na primeira vez)
cd backend
cargo run

# terminal 2 — app em http://localhost:5173 (o Vite repassa /api para o backend)
cd web
npm install
npm run dev
```

O backend é opcional: sem ele o app funciona só com o armazenamento do navegador e a toolbar
mostra **Local**. Com ele no ar, mostra **Synced**.

| Script                 | O que faz                                  |
| ---------------------- | ------------------------------------------ |
| `npm run dev`          | servidor de desenvolvimento                |
| `npm run build`        | type-check (`vue-tsc`) + build de produção |
| `npm test`             | testes (Vitest + jsdom)                    |
| `npm run test:watch`   | testes em modo watch                       |
| `npm run lint`         | ESLint                                     |
| `npm run format`       | Prettier (escreve)                         |
| `npm run format:check` | Prettier (só verifica)                     |

Backend: `cargo test` (testes de integração da API), `cargo clippy`, `cargo fmt`.

## Backend

Configuração por variáveis de ambiente:

| Variável                  | Padrão              | Uso                                                                                                    |
| ------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| `FLUIN_ADDR`              | `127.0.0.1:3000`    | endereço de escuta (`0.0.0.0:3000` para expor)                                                         |
| `FLUIN_DATABASE_URL`      | `sqlite://fluin.db` | arquivo SQLite (criado se não existir; migrações automáticas)                                          |
| `FLUIN_API_TOKEN`         | —                   | se definido, a API exige `Authorization: Bearer <token>`                                               |
| `FLUIN_STATIC_DIR`        | —                   | serve o app compilado (ex.: `../web/dist`) no mesmo servidor                                           |
| `FLUIN_MCP_ALLOWED_HOSTS` | —                   | hostnames extras aceitos em `/mcp`, além de `localhost`/`127.0.0.1`/`::1` (em produção, o seu domínio) |
| `RUST_LOG`                | `fluin=info,…`      | nível de log                                                                                           |

API (`/api`):

| Método | Rota                     | Corpo / query                | Resposta                               |
| ------ | ------------------------ | ---------------------------- | -------------------------------------- |
| GET    | `/health`                |                              | `{ status, version }`                  |
| GET    | `/projects`              |                              | `[{ id, name, revision, updatedAt }]`  |
| GET    | `/projects/{id}`         |                              | `{ revision, updatedAt, project }`     |
| PUT    | `/projects/{id}`         | `{ baseRevision, project }`  | `{ revision, updatedAt }`              |
| DELETE | `/projects/{id}`         | `?baseRevision=n` (opcional) | 204                                    |
| GET    | `/projects/{id}/spec.md` | `?view=<id>` (opcional)      | a spec em Markdown (ver abaixo)        |
| GET    | `/events`                |                              | stream SSE com as mudanças de projetos |

Fora de `/api`, o servidor também expõe **`/mcp`**, o servidor MCP para agentes (seção
[Specs com agentes](#specs-com-agentes)). O mesmo `FLUIN_API_TOKEN` protege `/api` e `/mcp`.

Cada projeto é guardado como um documento JSON (o mesmo formato do export) com um número de
`revision`. `baseRevision` é a revisão em que a cópia do cliente se baseia (`null` para criar);
se o servidor já estiver em outra revisão a resposta é `409 { error: "conflict", current }`, e
nada é sobrescrito às cegas.

### Produção (um único servidor)

```sh
cd web && npm run build
cd ../backend && cargo build --release
FLUIN_ADDR=0.0.0.0:3000 \
FLUIN_DATABASE_URL=sqlite:///var/lib/fluin/fluin.db \
FLUIN_STATIC_DIR=../web/dist \
FLUIN_API_TOKEN=<um segredo longo> \
./target/release/fluin
```

- O SQLite precisa de **disco persistente** (VPS, ou volume no Fly.io/Railway). Hospedagem
  serverless apaga o arquivo do banco.
- Ainda não há login: o `FLUIN_API_TOKEN` é a proteção provisória. Sem ele, num endereço público,
  qualquer pessoa lê e altera os projetos (o servidor avisa isso no log ao iniciar). No navegador,
  o token é lido de `localStorage['fluin:api-token']`; se o servidor exigir e ele faltar, o app
  mostra como configurar.
- `/mcp` só aceita `localhost`, `127.0.0.1`, `::1` e os hostnames de `FLUIN_MCP_ALLOWED_HOSTS`
  (proteção contra DNS rebinding). Em produção, acrescente o seu domínio, por exemplo
  `FLUIN_MCP_ALLOWED_HOSTS=fluin.exemplo.com`.
- Backup: copie o arquivo `.db` (com o servidor parado) ou use `sqlite3 fluin.db ".backup x.db"`.

## Specs com agentes

O Fluin serve para escrever a **spec** de um software em forma de mapa, conversando com um
agente: você discute, o agente vai registrando no mapa (você acompanha ao vivo no navegador) e,
com a spec pronta, pede para ele implementar a partir dela. O mapa é a fonte da verdade; o
Markdown é só uma leitura gerada na hora.

### Convenção

| No Fluin             | Na spec                                                                          |
| -------------------- | -------------------------------------------------------------------------------- |
| Projeto              | uma spec (um software ou uma feature grande)                                     |
| View                 | um módulo ("Visão geral", "Autenticação", "Pagamentos"...)                       |
| Ideia                | requisito, comportamento ou conceito; **notas** = detalhes e critérios de aceite |
| Decisão              | condição sim/não no fluxo do sistema, com os dois ramos                          |
| Status `Open`        | ainda precisa ser discutido; o agente **não implementa** o que está aberto       |
| Status `Implemented` | já foi construído (o agente marca ao terminar)                                   |
| Apresentação         | tour de revisão da spec, montado pelo agente                                     |

Sem status significa decidido. Editar o texto ou as notas de um nó implementado tira o status
(ele volta a precisar ser implementado). O status se troca no painel do nó selecionado.

### Conectar o Claude Code

Com o backend rodando:

```sh
claude mcp add --transport http fluin http://127.0.0.1:3000/mcp
# com FLUIN_API_TOKEN definido:
claude mcp add --transport http fluin http://127.0.0.1:3000/mcp --header "Authorization: Bearer <token>"
```

Ferramentas do servidor:

| Ferramenta       | O que faz                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `list_projects`  | specs, com total de nós, abertos e implementados                                                                        |
| `create_project` | cria uma spec com uma view vazia                                                                                        |
| `get_spec`       | lê a spec em Markdown (com `id:` de cada nó) ou o JSON cru                                                              |
| `edit_spec`      | aplica um lote de operações (tudo ou nada); refs `$nome` ligam nós do mesmo lote, e o servidor posiciona os nós sozinho |
| `set_status`     | marca vários nós como `open`, `implemented` ou decidido                                                                 |

Apresentações feitas pelo agente podem ter "mergulho", como no demo: num frame de
`set_presentation`, use `{ "node": "$x", "linkTo": { "presentation": "$detalhe" } }`. Ao
substituir uma apresentação, os frames dos nós que continuam mantêm o id e o mergulho; links
para frames removidos são limpos.

Prompts prontos: `/mcp__fluin__write_spec` (conduz a conversa e escreve a spec) e
`/mcp__fluin__implement_spec` (lê a spec, para se houver nós abertos, implementa e marca).

No navegador, o botão **Follow** (ao lado do indicador de sync) faz a tela ir até o que o agente
está editando. Ele não mexe na tela durante uma apresentação nem enquanto você edita um nó.

Para o agente saber qual spec pertence a um repositório, coloque no `CLAUDE.md` dele:

```md
## Spec

The spec for this repo lives in Fluin, project `<project id>` (MCP server `fluin`).
Before implementing, read it with `get_spec`. Don't implement nodes marked open; ask instead.
After implementing, mark the nodes with `set_status` → implemented.
```

## Conceitos

- **Projeto** → várias **views** (cada view é um grafo de nós e arestas) e várias
  **apresentações**.
- **Nó**: `idea` (retângulo) ou `decision` (losango; arestas de saída recebem `yes`/`no`).
  Notas longas ficam em `notes` e aparecem durante a apresentação.
- **Apresentação**: lista de _frames_ (view + nó). Um frame pode ter `linkTo` para um frame de
  outra apresentação; ao avançar, a apresentação "mergulha" nela e, ao terminar, volta para o
  frame seguinte de quem chamou (pilha de retorno, profundidade máxima 8).

## Arquitetura do front

```
web/src/
├── composables/useProjectsStore.ts  # fachada pública do estado (API usada pelos componentes)
├── store/
│   ├── state.ts             # refs/computeds — única fonte de verdade
│   ├── persistence.ts       # localStorage, migrações, seed do demo, export/import
│   ├── history.ts           # undo/redo: uma linha do tempo linear por projeto
│   ├── projects.ts          # projetos e views
│   ├── graph.ts             # nós, arestas, navegação por teclado
│   ├── presentations.ts     # edição de apresentações (tudo entra no undo)
│   ├── player.ts            # reprodução, mergulho/retorno, animação de portal
│   ├── camera.ts            # alvos de câmera (fit, foco em nó)
│   ├── sync.ts              # sincronização com o backend (opcional)
│   ├── events.ts            # stream de mudanças do servidor (/api/events)
│   ├── follow.ts            # "Follow": ir até o que o agente está editando
│   ├── integrity.ts         # limpeza de frames/links órfãos
│   ├── presentationOrder.ts # ordem sugerida de leitura de uma view
│   └── runtime.ts           # estado de animação NÃO reativo (lido a cada frame)
├── engine/                  # renderização em canvas e dimensionamento de nós
├── components/              # toolbar, canvas, modais, overlay de apresentação
└── data/                    # projeto de demonstração
```

Decisões que valem saber:

- **Animações fora da reatividade.** Escalas de nós, progresso de arestas e a animação de portal
  vivem em `Map`s simples (`store/runtime.ts`) para não pagar o custo de proxies do Vue a 60fps.
- **Render sob demanda.** O loop do canvas só redesenha quando algo visível mudou (estado,
  câmera, animação em curso). Parado, o editor não consome GPU.
- **Undo linear por projeto.** Cada passo guarda os nós/arestas da view afetada + as
  apresentações. Desfazer numa view pode trazer você para a view onde a mudança aconteceu.
- **Persistência.** O `localStorage` (`fluin:projects:v3`) é a cópia de trabalho, salva com
  debounce de 250 ms e na saída da página. O app funciona inteiro offline.
- **Sincronização.** Com o backend no ar, `store/sync.ts` compara cada projeto local com o hash
  da última versão sincronizada e com a revisão do servidor: envia o que mudou aqui, baixa o que
  mudou lá e, se os dois lados mudaram, mostra a versão do servidor e guarda a local como
  "(conflict copy)". Roda ao abrir, ~1 s depois de cada edição, ao voltar o foco para a aba, ao
  reconectar e a cada 15 s enquanto o servidor estiver fora. Um navegador novo que entra num
  servidor com projetos descarta o projeto vazio inicial e o demo intocado, em vez de enviá-los. Se o salvamento falhar (cota cheia, storage bloqueado) aparece um
  aviso. Use **Projeto → Export** para guardar uma cópia em `.fluin.json` e **Import** para
  trazê-la de volta (importar nunca sobrescreve um projeto existente).
- **Projeto demo.** Na primeira execução o app adiciona o projeto de demonstração. Para enviar
  uma versão nova do demo a quem já o tem, incremente `DEMO_SEED_VERSION` em
  `store/persistence.ts`: cópias não editadas são substituídas; cópias editadas são mantidas ao
  lado da nova, com o sufixo "(your edits)".
