# Specs no Fluin escritas e lidas por agentes (via MCP)

Data: 2026-12-01 · Status: aguardando aprovação

## Intenção

O Fluin passa a ser o lugar onde se escreve a **spec** de um software, no espírito do Spec Driven
Development, mas em forma de mapa: ideias, decisões sim/não, notas, views e apresentações. Os
objetos visuais guiam o raciocínio de quem decide; as apresentações servem para revisar a spec
em ordem.

O fluxo de trabalho desejado:

1. O usuário conversa com um agente (Claude Code) sobre o software.
2. O agente vai **escrevendo a spec no Fluin** pelo MCP; o usuário acompanha no navegador, ao vivo,
   e pode editar à mão também.
3. Com a spec pronta, o usuário pede: "implementa a spec". O agente **lê a spec** pelo MCP (como
   Markdown gerado do mapa), implementa no repositório e **marca no mapa** o que foi implementado.

O mapa é a única fonte da verdade. O Markdown é uma *renderização* gerada sob demanda; ninguém o
edita e ele nunca é importado de volta.

## Objetivos

- Um agente consegue criar, ler e editar projetos do Fluin por um servidor MCP, sem calcular
  coordenadas nem montar o JSON do projeto à mão.
- O agente consegue montar um trecho inteiro da spec (vários nós ligados) numa única chamada.
- O mapa diz o que ainda está em aberto e o que já foi implementado (status por nó).
- A spec pode ser lida como Markdown estruturado, com ids dos nós, para o agente implementar e
  depois referenciar nós ao atualizar status.
- O navegador mostra as mudanças feitas pelo agente em poucos segundos, sem recarregar a página.
- O agente "sabe o método": o próprio servidor MCP explica como uma spec é organizada no Fluin e
  oferece prompts prontos para escrever e para implementar uma spec.

## Não-objetivos

- **Edição simultânea humano + agente no mesmo projeto.** O usuário confirmou que isso
  praticamente não acontece. A resolução de conflito atual ("(conflict copy)") continua valendo
  para o caso raro.
- **Decisões com mais de duas opções.** Decisão continua sendo sim/não (`branch: 'yes' | 'no'`).
- Chat dentro do Fluin (foi considerado e adiado; ver Abordagens).
- Login/contas. A proteção continua sendo o `FLUIN_API_TOKEN` opcional; auth e deploy são do
  usuário.
- Importar Markdown para o mapa.

## Anti-objetivos (seria fracasso mesmo funcionando)

- O Markdown virar uma segunda fonte da verdade que precisa ser mantida em sincronia.
- O agente produzir mapas ilegíveis (nós sobrepostos, tudo numa linha) que o humano precisa
  arrumar à mão para conseguir ler.
- O agente implementar partes da spec que ainda estão em aberto.
- Quebrar o uso atual do Fluin sem agente (offline-first, localStorage como cópia de trabalho).

## Restrições

- Front: Vue 3 + TS estrito (`erasableSyntaxOnly`), canvas próprio, store em `web/src/store/*`.
- Backend: Rust 2024 + Axum 0.8 + sqlx/SQLite. Projetos são documentos JSON com `revision`
  (concorrência otimista via `put_project(id, name, &Value, base_revision)`).
- O formato do projeto é o de `web/src/types/project.ts`. Projetos antigos (sem os campos novos)
  continuam válidos.
- UI em inglês; conteúdo do demo em português; sem i18n.
- Um binário só para deploy (API + front estático + MCP).

## Abordagens consideradas

**A. Conversa no Claude Code + servidor MCP do Fluin (escolhida pelo usuário).** O agente que
escreve a spec é o mesmo que implementa; não há chave de API dentro do app; o Fluin fica aberto no
navegador mostrando o mapa ao vivo. Custo: a conversa acontece fora do Fluin.

**B. Chat dentro do Fluin, backend chamando a API da Anthropic.** Tudo numa tela só, mas exige
chave e custo por uso, um loop de agente no backend, e a implementação aconteceria em outro lugar
de qualquer jeito. Pode vir depois reaproveitando as mesmas operações de edição.

Dentro de A, onde roda o MCP:

- **Dentro do backend Rust, endpoint HTTP `/mcp` (escolhido, decisão do Claude).** Um deploy só,
  acesso direto ao banco, mesmo token, e o backend já é quem avisa o navegador das mudanças. O
  cálculo de tamanho dos nós (`computeNodeDimensions`) e o posicionamento são aritmética simples e
  são portados para Rust.
- Servidor stdio separado em TypeScript chamando a API REST. Reaproveitaria o código de layout do
  front, mas seriam dois processos para instalar/deployar e o agente só funcionaria na máquina onde
  o servidor roda.

## Design

### 1. Modelo de dados: status do nó

`FlowNode` ganha um campo opcional:

```ts
status?: 'open' | 'implemented'
```

- **ausente** = decidido/normal (é o que todo nó existente e todo nó criado à mão já é).
- **`open`** = pergunta ou requisito ainda não resolvido. O agente não implementa nós abertos nem
  o que depende só deles.
- **`implemented`** = o agente (ou o humano) marcou como feito.

(Decisão do Claude: três estados com "decidido" implícito, para não obrigar o humano a marcar
nada no uso normal.)

Regras de status (decisão do Claude):
- **O que bloqueia:** qualquer nó `open` dentro do escopo que está sendo implementado (o projeto
  inteiro, ou uma view quando o escopo é uma view) bloqueia aquele escopo. O agente lista esses nós
  e pergunta ao humano antes de implementar. Regra simples de propósito: nada de calcular quais
  descendentes dependem "só" de um nó aberto. O servidor calcula a lista (Markdown e
  `list_projects`), o prompt só obedece.
- **Mudou depois de implementado:** editar o texto ou as notas de um nó `implemented` (no editor
  ou por `update_node`) volta o status para ausente (decidido). Assim a próxima implementação
  pega o requisito alterado. Mover o nó ou mudar arestas não mexe no status.

Front:
- `normalizeNode` aceita e valida `status` (valores desconhecidos são descartados).
- O canvas desenha um indicador discreto por status (ex.: "?" para `open`, "✓" para
  `implemented`) que funciona nos temas claro e escuro e não muda o tamanho do nó.
- O `NodeDetailsBar` permite trocar o status do nó selecionado. Mudança de status entra no
  histórico de undo como as outras edições.

Convenções que já existem e o MCP respeita: num nó de decisão, a aresta `branch: 'yes'` sai pela
porta direita e `'no'` pela de baixo; `notes` guarda detalhe e critérios de aceite.

### 2. Convenção de spec no Fluin

Documentada nas instruções do servidor MCP (campo `instructions`) e no README:

- **Projeto** = uma spec (um software ou uma feature grande).
- **View** = um módulo/área da spec ("Visão geral", "Autenticação", "Pagamentos"...).
- **Ideia** = requisito, comportamento ou conceito. **Notas** = detalhes e critérios de aceite.
- **Decisão** = condição sim/não no fluxo do sistema (ex.: "Usuário é membro?"), com os dois
  ramos.
- **Status `open`** = o que ainda precisa ser discutido.
- **Apresentação** = tour de revisão da spec, montado pelo agente para o humano aprovar.
- Ao implementar: ler a spec, recusar/perguntar sobre nós `open`, implementar, marcar
  `implemented`.

### 3. Servidor MCP (Rust, dentro do backend)

- Crate `rmcp` (SDK oficial em Rust), transporte *streamable HTTP*, montado em `/mcp` no mesmo
  router Axum (fora de `/api`, sem passar pelo fallback do SPA).
- Autenticação: se `FLUIN_API_TOKEN` estiver definido, `/mcp` exige o mesmo
  `Authorization: Bearer`.
- Conexão no Claude Code (documentar no README):
  `claude mcp add --transport http fluin http://127.0.0.1:3000/mcp [--header "Authorization: Bearer …"]`

**Ferramentas** (conjunto pequeno; a edição em lote é o centro):

| Ferramenta | O que faz |
|---|---|
| `list_projects` | id, nome, revisão, atualização, nº de nós abertos/implementados |
| `create_project(name)` | cria projeto com uma view inicial; devolve ids |
| `get_spec(project_id, format?)` | `markdown` (padrão) ou `json` (projeto cru) |
| `edit_spec(project_id, operations[])` | aplica uma lista de operações de forma **atômica** |
| `set_status(project_id, node_ids[], status)` | atalho para marcar implementado/aberto em lote |

Operações de `edit_spec`:

- `add_view {ref?, name}`, `rename_view {view, name}`, `delete_view {view}`
- `add_node {ref?, view, kind, text, notes?, status?, parent?, branch?}`: se `parent` é dado, o nó é
  ligado a ele e posicionado automaticamente; `branch` é obrigatório quando o pai é decisão
  (`yes`/`no`) e proibido caso contrário.
- `update_node {node, text?, notes?, status?, kind?}` (recalcula dimensões quando o texto muda)
- `delete_node {node}` (remove arestas e frames de apresentação ligados a ele)
- `connect {source, target, branch?, bidirectional?}`, `disconnect {edge}`
- `set_presentation {ref?, presentation?, name, frames: [node...]}`: cria ou substitui por inteiro
  a lista de frames de uma apresentação.

`ref` é um apelido temporário (ex.: `"$login"`) que operações seguintes do mesmo lote podem usar
no lugar de um id, para o agente criar uma árvore inteira numa chamada. A resposta devolve o mapa
`ref → id` gerado.

Regras de execução:
- Todas as operações valem ou nenhuma vale. Erro devolve a operação que falhou (índice e motivo),
  em texto que o agente entenda e corrija.
- Ler projeto → aplicar → `put_project` com a revisão lida. Em conflito de revisão (o navegador
  gravou no meio), relê e reaplica, até 3 tentativas.
- `updatedAt` do projeto/view/presentação é atualizado como o front faz.
- O projeto em Rust é manipulado com structs tipadas que **preservam campos desconhecidos**
  (`#[serde(flatten)]`), para não apagar dados que o front grave e o backend não conheça.

**Layout automático** (porte para Rust):
- Dimensões: mesma fórmula de `computeNodeDimensions` em `web/src/engine/nodeLayout.ts`. Um teste
  compara os dois lados com os mesmos casos para não divergirem.
- Filho de um pai: mesma regra de `branchNodeInDirection` (direita para ideia/`yes`, baixo para
  `no`, passos `max(270, w+110)` / `max(185, h+95)`, deslocamento para não cair em cima de outro
  nó), com as portas correspondentes na aresta.
- Nó sem pai: abaixo do nó mais baixo da view, alinhado à esquerda, com espaçamento. View vazia:
  começa em (0, 0).
- Objetivo é "legível sem arrumar", não "ótimo". Algoritmo de layout melhor fica fora deste
  escopo.

**Instruções e prompts do MCP:**
- `instructions` do servidor: a convenção da seção 2, em inglês, curta.
- Prompts: `write_spec` (conduzir a conversa, registrar decisões, deixar perguntas como `open`,
  montar a apresentação de revisão no fim) e `implement_spec(project_id, view?)` (ler a spec do
  escopo, listar nós `open` do escopo e parar para perguntar se houver algum, implementar, marcar
  `implemented`). No Claude Code
  aparecem como `/mcp__fluin__write_spec` e `/mcp__fluin__implement_spec`.

### 4. Markdown gerado

Gerado no backend (Rust), exposto por `get_spec` e por `GET /api/projects/{id}/spec.md`
(`text/markdown`, mesmo token).

Estrutura (`get_spec` e `spec.md` aceitam `view` opcional para gerar só aquela view):
- `# <projeto>`, seguido de um resumo: total de nós, quantos `open` (com a lista, marcada como
  bloqueio do escopo) e quantos `implemented`.
- Uma seção `## <view>` por view, na ordem do projeto.
- Dentro da view, percorre a partir dos nós sem arestas de entrada, na mesma ordem de
  `computePresentationOrder` (BFS, ramo `yes` antes), como lista aninhada:
  - ideia: `- <texto> [open|implemented] <!-- id -->` + notas indentadas abaixo
  - decisão: `- **<texto>**` com sub-itens `Sim → …` e `Não → …`
  - nó já visitado (ciclo ou junção): `↪ volta para "<texto>"`, sem repetir o conteúdo
  - arestas bidirecionais são indicadas como tal
  - nós soltos (sem aresta) entram no fim da view
- `## Apresentações`: cada apresentação com a ordem dos frames (texto dos nós).

Os ids dos nós aparecem (comentário HTML ou formato equivalente) para o agente usar em
`set_status`/`edit_spec` sem confundir nós com o mesmo texto.

### 5. Atualização ao vivo no navegador

**View aberta é estado do navegador, não da spec** (decisão do Claude, levantada na revisão).
Hoje `activeViewId` fica dentro do projeto e entra no hash que o `sync.ts` usa para detectar
mudança local. Só trocar de aba de view ou tocar a apresentação marcaria o projeto como alterado e
geraria "(conflict copy)" a cada escrita do agente, exatamente no fluxo deste design. Então:
- `activeViewId` sai do hash de mudança e da comparação de conflito.
- Ao adotar uma versão remota, o navegador mantém a sua view aberta (se ela ainda existir).
- O MCP nunca altera `activeViewId`. O campo continua no documento por compatibilidade.
- Efeito colateral aceito: a última view aberta deixa de acompanhar o usuário entre dispositivos.

- Backend: um canal `tokio::sync::broadcast` no `AppState`. Toda escrita ou exclusão bem-sucedida,
  pela API REST ou pelo MCP, publica
  `{projectId, revision | deleted, source: 'mcp' | 'api', viewIds?, nodeIds?}`. Nas escritas do
  MCP, `viewIds` são as views tocadas pelo lote (a última primeiro) e `nodeIds` os nós criados ou
  alterados.
- `GET /api/events`: stream SSE desses eventos (mesmo token). O front abre com `fetch` +
  `ReadableStream` (não `EventSource`), para mandar o header `Authorization` e não colocar o
  token na URL.
- Front (`sync.ts`): ao receber evento de um projeto com revisão maior que a conhecida, roda o
  `reconcile` (ou um pull só daquele projeto). Como não há edição simultânea, o caminho normal é
  "sem mudança local → adota a versão do servidor"; se houver mudança local, vale a regra atual de
  cópia de conflito.
- Reconexão com backoff; o sync por foco/online continua como fallback. Sem backend, nada muda
  (modo local).
- Ao adotar uma versão remota, o histórico de undo daquele projeto é descartado (comportamento
  atual de `adoptRemote`). Aceitável porque humano e agente não editam ao mesmo tempo.
- **Seguir o agente (escolha do usuário).** Botão "Follow" na toolbar, ligado por padrão,
  guardado por navegador (`localStorage`). Ligado, depois de adotar uma escrita com
  `source: 'mcp'`, o navegador abre o projeto e a view tocada (`viewIds[0]`) e anima a câmera para
  enquadrar os `nodeIds` (ou a view inteira se a lista estiver vazia). Exceções (decisão do
  Claude): durante a apresentação ou com um nó em edição de texto, o mapa é atualizado mas a tela
  não se move. Escritas vindas de outro navegador (`source: 'api'`) nunca movem a tela. Desligado,
  o mapa só se atualiza no lugar.
- Se a view aberta no navegador mudou, o canvas re-renderiza (o render sob demanda já observa o
  estado). Se a view ou o nó selecionado deixou de existir, a seleção é corrigida como já ocorre
  em `ensureValidSelection`.

### 6. Documentação

README (português): seção "Specs com agentes" com a convenção, como conectar o Claude Code, as
ferramentas e os prompts, e um trecho sugerido para o `CLAUDE.md` do repositório que vai ser
implementado (qual projeto do Fluin é a spec dele e que o agente deve usar `get_spec` antes e
`set_status` depois).

## Testes

- Rust: operações de `edit_spec` (refs, atomicidade, validação de `branch`, exclusões em cascata,
  retry em conflito), layout (dimensões iguais às do front; filhos não se sobrepõem), geração de
  Markdown (decisões, ciclos, nós soltos, status, apresentações), `/mcp` com token, SSE emitindo
  evento em escrita REST e MCP.
- Front (Vitest): normalização de `status`, evento de servidor gerando pull, nenhuma regressão nos
  29 testes atuais.
- E2E (headless, como já feito): agente simulado chama `edit_spec` via HTTP e o nó aparece no
  navegador sem recarregar, com a tela indo até ele (Follow ligado) ou parada (Follow desligado);
  status aparece no canvas.

## Fica a critério de quem construir

- Desenho exato dos indicadores de status e do controle no `NodeDetailsBar`.
- Formato exato do id no Markdown e o texto das instruções/prompts do MCP.
- Modo stateless ou com sessão do transporte HTTP do `rmcp`.
- Estrutura interna dos módulos Rust (ex.: `spec/ops.rs`, `spec/layout.rs`, `spec/markdown.rs`,
  `mcp.rs`, `events.rs`).
