import { computeNodeDimensions } from '../engine/nodeLayout'
import type { FlowNode, NodeKind, Project } from '../types/project'

function makeNode(
  id: string,
  kind: NodeKind,
  text: string,
  x: number,
  y: number,
  notes: string
): FlowNode {
  const { width, height } = computeNodeDimensions(kind, text)
  return { id, kind, text, notes, x, y, width, height }
}

export const AARON_PROJECT_ID = 'proj-aaron-membership'

export function createAaronMembershipProject(): Project {
  const now = new Date().toISOString()

  return {
    id: AARON_PROJECT_ID,
    name: 'Aaron — Membership',
    createdAt: now,
    updatedAt: now,
    activeViewId: 'view-aaron-overview',
    views: [
      // =========================================================================
      // VIEW 1: Visão Geral — O Mapa-Mundi das Dualidades (com 3 Portais de Mergulho)
      // =========================================================================
      {
        id: 'view-aaron-overview',
        name: 'Visão Geral',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'ov-1',
            'idea',
            'Nó Aaron & Identidade',
            0,
            0,
            'Um nó sem alcance não passa de código morto. Cada nó é designado a um serviço ou grupo de serviços e possui: ID, IP, nome do serviço, capabilities (tags), endpoint e canal de chamadas RPC.'
          ),
          makeNode(
            'ov-2',
            'idea',
            'QUIC + mTLS 1.3',
            330,
            0,
            'Autenticação mútua verifica dois requisitos obrigatórios:\n1. Certificado do par assinado pela mesma CA do cluster.\n2. Domínios dos certificados coincidem.\nO ingresso ocorre sempre junto ao módulo de cluster.'
          ),
          makeNode(
            'ov-3',
            'idea',
            'Admissão & Silêncio',
            660,
            0,
            'Admissão no Raft (Known, Approved, Removed) é ortogonal à Liveness (Online, Offline, Draining). Pela regra de silêncio, conexões não-aprovadas ficam sem resposta até fechar em MEMBERSHIP_TIMEOUT (15s).'
          ),
          makeNode(
            'ov-4',
            'decision',
            'Papel do Membro:\nÉ Controller?',
            1000,
            0,
            'Dualidade central do membership no Aaron:\n• Sim → Controller (tag estática service:controller)\n• Não → Worker (tag service:<nome_do_servico>)'
          ),
          makeNode(
            'ov-5',
            'idea',
            'Controller (Raft)',
            1360,
            -145,
            'Compõe o cluster de controle (pode acumular outras tags, mas carrega a responsabilidade por todo o cluster). Topologia fortemente consistente e liveness 100% via Raft (sem loop de ping).'
          ),
          makeNode(
            'ov-6',
            'idea',
            'Worker (Pings + Sharding)',
            1360,
            165,
            'Executa serviço simples em nó único ou forma subclusters particionados (sharding) pela mesma tag service:<nome>. Topologia eventualmente consistente e liveness via pings periódicos.'
          ),
          makeNode(
            'ov-7',
            'idea',
            'Topologia Local (KV)\nTipo Tabela ARP',
            1740,
            10,
            'Semelhante a uma tabela ARP distribuída e persistida no KV interno de todo nó. Iniciar/bootstrap do cluster NÃO pertence ao membership — é o módulo de cluster que inicializa e alimenta a topologia.'
          ),
        ],
        edges: [
          {
            id: 'e-ov-1',
            source: 'ov-1',
            target: 'ov-2',
            sourcePort: 'right',
            targetPort: 'left',
            bidirectional: true,
          },
          { id: 'e-ov-2', source: 'ov-2', target: 'ov-3', sourcePort: 'right', targetPort: 'left' },
          { id: 'e-ov-3', source: 'ov-3', target: 'ov-4', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-ov-4',
            source: 'ov-4',
            target: 'ov-5',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ov-5',
            source: 'ov-4',
            target: 'ov-6',
            sourcePort: 'bottom',
            targetPort: 'left',
            branch: 'no',
          },
          {
            id: 'e-ov-6',
            source: 'ov-5',
            target: 'ov-7',
            sourcePort: 'right',
            targetPort: 'top',
            bidirectional: true,
          },
          {
            id: 'e-ov-7',
            source: 'ov-6',
            target: 'ov-7',
            sourcePort: 'right',
            targetPort: 'bottom',
            bidirectional: true,
          },
        ],
      },

      // =========================================================================
      // VIEW 2: Admissão & Operação — Estados Raft, Regra de Silêncio e Diagnóstico
      // =========================================================================
      {
        id: 'view-aaron-ops',
        name: 'Admissão & Operação',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'op-1',
            'idea',
            'Tentativa de Ingresso\n(Janela 15s)',
            0,
            0,
            'Cliente abre conexão QUIC para MEMBERSHIP_ADDR (default 0.0.0.0:19000). A tentativa dura até MEMBERSHIP_TIMEOUT (default 15s); caso expire em silêncio, o cliente tenta novamente.'
          ),
          makeNode(
            'op-2',
            'decision',
            'mTLS 1.3 válido?\n(CA + Domínio)',
            340,
            0,
            'Valida se o certificado do par foi assinado pela mesma CA do cluster e se os domínios coincidem.'
          ),
          makeNode(
            'op-3',
            'idea',
            'Rejeição no Handshake TLS',
            340,
            245,
            'Falha imediata na camada TLS antes do membership (não aguarda os 15s de silêncio nem registra Known). Operador deve corrigir certificado/CA.'
          ),
          makeNode(
            'op-4',
            'decision',
            'Cluster já inicializado?',
            700,
            0,
            'Verifica se o módulo de cluster já realizou o bootstrap do cluster.'
          ),
          makeNode(
            'op-5',
            'idea',
            'Silêncio sem Registro (15s)',
            700,
            245,
            'Regra de silêncio: com o cluster ainda não inicializado, nenhuma resposta é enviada, o nó NÃO é registrado como Known e a conexão fecha aos 15s.'
          ),
          makeNode(
            'op-6',
            'decision',
            'Status no Raft\né Approved?',
            1060,
            0,
            'Todo nó possui estado de admissão replicado entre os controllers via Raft (sobrevive a failover de leader): Known, Approved ou Removed.'
          ),
          makeNode(
            'op-7',
            'decision',
            'Status é Removed?',
            1060,
            245,
            'Distingue nós aguardando aprovação (Known) de nós banidos/removidos explicitamente pelo operador (Removed).'
          ),
          makeNode(
            'op-8',
            'idea',
            'Banido (Removed)\nIgnora KV Antigo',
            1430,
            245,
            'Além de bloquear novos ingressos em silêncio, reconexões e pings de nós Removed são ignorados/recusados pelos controllers mesmo que o nó ainda tenha topologia antiga salva no KV local.'
          ),
          makeNode(
            'op-9',
            'idea',
            'Aguarda em Known\n(Aprovar via CLI/API)',
            1060,
            490,
            'Nó autenticado aguarda aprovação manual do operador no controller leader. Permanece na regra de silêncio (15s) até mudar para Approved.'
          ),
          makeNode(
            'op-10',
            'idea',
            'Admitido (Approved)\n→ Endpoint do Leader',
            1430,
            0,
            'Recebe resposta unificada (idêntica para controller e worker) contendo apenas o endpoint do controller leader (ou Redirect se bateu em follower). Topologia, Raft e atribuições vêm depois no leader.'
          ),
          makeNode(
            'op-11',
            'idea',
            'Liveness Ortogonal\n(Online / Offline / Draining)',
            1800,
            0,
            'Falhas de ping ou shutdown gracioso marcam o nó como Offline ou Draining na topologia, mas NUNCA rebaixam seu estado de admissão de Approved para Removed.'
          ),
        ],
        edges: [
          { id: 'e-op-1', source: 'op-1', target: 'op-2', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-op-2',
            source: 'op-2',
            target: 'op-3',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-op-3',
            source: 'op-2',
            target: 'op-4',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-op-4',
            source: 'op-4',
            target: 'op-5',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-op-5',
            source: 'op-4',
            target: 'op-6',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-op-6',
            source: 'op-6',
            target: 'op-7',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-op-7',
            source: 'op-7',
            target: 'op-8',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-op-8',
            source: 'op-7',
            target: 'op-9',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-op-9',
            source: 'op-6',
            target: 'op-10',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-op-10',
            source: 'op-10',
            target: 'op-11',
            sourcePort: 'right',
            targetPort: 'left',
          },
        ],
      },

      // =========================================================================
      // VIEW 3: Controller (Dev) — 3 Raias de Ciclo de Vida (Bootstrap / Connection / Shutdown)
      // =========================================================================
      {
        id: 'view-aaron-controller',
        name: 'Controller (Dev)',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'ct-0',
            'idea',
            'Controller\n(service:controller)',
            0,
            390,
            'Possui estaticamente a tag service:controller. Seu controle de liveness ocorre inteiramente via Raft (não executa loop de ping de membership). Dividido em 3 eventos independentes.'
          ),

          // Raia 1: On-Bootstrap
          makeNode(
            'ct-1',
            'idea',
            'Evento: On-Bootstrap',
            350,
            -220,
            'Ao iniciar, consulta o KV interno para saber se já fez parte de um cluster anteriormente.'
          ),
          makeNode(
            'ct-2',
            'decision',
            'Já fez parte\nde um cluster?',
            700,
            -220,
            'Verifica se já existe topologia de controllers salva no KV interno.'
          ),
          makeNode(
            'ct-3',
            'idea',
            'Reconecta só pelo KV\n(Com Backoff)',
            1080,
            -220,
            'Tenta indefinidamente apenas nos controllers salvos na topologia local (KV). Nunca volta a usar MEMBERSHIP_ENDPOINT. Se cair em follower, descobre o leader atual (se estiver Removed, é recusado).'
          ),
          makeNode(
            'ct-4',
            'decision',
            'MEMBERSHIP_ENDPOINT\ndefinido?',
            700,
            15,
            'Caminho de um controller novo que nunca participou de um cluster.'
          ),
          makeNode(
            'ct-5',
            'idea',
            'Solicita Ingresso\n(Entra como Known)',
            1080,
            15,
            'Pede ingresso em MEMBERSHIP_ENDPOINT, entra como Known no Raft e aguarda aprovação manual (Approved), retentando a cada MEMBERSHIP_TIMEOUT (15s).'
          ),
          makeNode(
            'ct-6',
            'idea',
            'Espera Passiva\n(Aguarda Módulo Cluster)',
            700,
            240,
            'Sem MEMBERSHIP_ENDPOINT: não inicializa cluster por conta própria. Fica em espera passiva aguardando o módulo de cluster inicializar e popular a topologia local.'
          ),

          // Raia 2: On-Connection
          makeNode(
            'ct-7',
            'idea',
            'Evento: On-Connection\n(0.0.0.0:19000)',
            350,
            490,
            'Recebe pedidos de ingresso em MEMBERSHIP_ADDR (default 0.0.0.0:19000) via QUIC com mTLS 1.3 (CA e domínio do cluster já autenticados).'
          ),
          makeNode(
            'ct-8',
            'decision',
            'Cluster inicializado?',
            700,
            490,
            'Verifica se o cluster já foi inicializado antes de registrar ou responder qualquer nó.'
          ),
          makeNode(
            'ct-9',
            'idea',
            'Regra de Silêncio (15s)',
            700,
            745,
            'Nenhuma resposta é enviada e a conexão é encerrada silenciosamente ao atingir MEMBERSHIP_TIMEOUT (15s). Se o cluster não estava inicializado, não registra Known.'
          ),
          makeNode(
            'ct-10',
            'decision',
            'Nó já conhecido\nna topologia?',
            1080,
            490,
            'Verifica no estado replicado via Raft se este nó já possui registro (Known, Approved ou Removed).'
          ),
          makeNode(
            'ct-11',
            'idea',
            'Registra Known no Raft\n(Follower → Leader)',
            1080,
            745,
            'Nó novo entra na topologia como Known via Raft. Se a conexão chegou em um Follower, o Follower encaminha o registro de Known internamente ao Leader mantendo silêncio total com o cliente.'
          ),
          makeNode(
            'ct-12',
            'decision',
            'Status é Approved?',
            1450,
            490,
            'Avalia o estado de admissão atual do nó já conhecido.'
          ),
          makeNode(
            'ct-13',
            'idea',
            'Silêncio / Recusa\n(Known ou Removed)',
            1450,
            745,
            'Status Known ou Removed seguem na regra de silêncio: nenhuma resposta é enviada e a conexão fecha ao atingir MEMBERSHIP_TIMEOUT (15s).'
          ),
          makeNode(
            'ct-14',
            'decision',
            'Este nó é o Leader?',
            1810,
            490,
            'Apenas nós Approved recebem resposta. Nunca redireciona um nó que não esteja Approved.'
          ),
          makeNode(
            'ct-15',
            'idea',
            'Resposta Unificada\n(Endpoint do Leader)',
            2180,
            490,
            'No Leader: devolve a resposta unificada contendo apenas o endpoint do controller leader (acordando a conexão estacionada ou respondendo no próximo retry).'
          ),
          makeNode(
            'ct-16',
            'idea',
            'Redirect para Leader',
            1810,
            745,
            'No Follower: responde Redirect apontando para o leader, garantindo confirmação linearizável no leader.'
          ),

          // Raia 3: On-Shutdown
          makeNode(
            'ct-17',
            'idea',
            'Evento: On-Shutdown',
            350,
            970,
            'Encerra o listener de membership de forma limpa. A transferência de liderança Raft é responsabilidade exclusiva do módulo de cluster.'
          ),
        ],
        edges: [
          // Root to 3 lifecycle events
          { id: 'e-ct-0a', source: 'ct-0', target: 'ct-1', sourcePort: 'top', targetPort: 'left' },
          {
            id: 'e-ct-0b',
            source: 'ct-0',
            target: 'ct-7',
            sourcePort: 'right',
            targetPort: 'left',
          },
          {
            id: 'e-ct-0c',
            source: 'ct-0',
            target: 'ct-17',
            sourcePort: 'bottom',
            targetPort: 'left',
          },

          // On-Bootstrap edges
          { id: 'e-ct-1', source: 'ct-1', target: 'ct-2', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-ct-2',
            source: 'ct-2',
            target: 'ct-3',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-3',
            source: 'ct-2',
            target: 'ct-4',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-ct-4',
            source: 'ct-4',
            target: 'ct-5',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-5',
            source: 'ct-4',
            target: 'ct-6',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },

          // On-Connection edges
          { id: 'e-ct-6', source: 'ct-7', target: 'ct-8', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-ct-7',
            source: 'ct-8',
            target: 'ct-9',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-ct-8',
            source: 'ct-8',
            target: 'ct-10',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-9',
            source: 'ct-10',
            target: 'ct-11',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-ct-10',
            source: 'ct-11',
            target: 'ct-9',
            sourcePort: 'left',
            targetPort: 'right',
          },
          {
            id: 'e-ct-11',
            source: 'ct-10',
            target: 'ct-12',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-12',
            source: 'ct-12',
            target: 'ct-13',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-ct-13',
            source: 'ct-12',
            target: 'ct-14',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-14',
            source: 'ct-14',
            target: 'ct-15',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-15',
            source: 'ct-14',
            target: 'ct-16',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
        ],
      },

      // =========================================================================
      // VIEW 4: Worker (Dev) — 3 Raias de Ciclo de Vida (Bootstrap / Ping / Shutdown)
      // =========================================================================
      {
        id: 'view-aaron-worker',
        name: 'Worker (Dev)',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'wk-0',
            'idea',
            'Worker\n(service:<nome>)',
            0,
            340,
            'Executa serviço simples em nó único ou subcluster com particionamento de carga (sharding) pela mesma tag service:<nome_do_servico>. Topologia eventualmente consistente.'
          ),

          // Raia 1: On-Bootstrap
          makeNode(
            'wk-1',
            'idea',
            'Evento: On-Bootstrap',
            350,
            -130,
            'Ao iniciar, consulta o KV interno para saber se já fez parte de um cluster.'
          ),
          makeNode(
            'wk-2',
            'decision',
            'Já fez parte\nde um cluster?',
            700,
            -130,
            'Verifica na topologia local (KV) se já possui controllers salvos.'
          ),
          makeNode(
            'wk-3',
            'idea',
            'Reconecta só pelo KV\n(Segue Redirect ao Leader)',
            1080,
            -130,
            'Tenta indefinidamente (com backoff) apenas nos controllers salvos no KV — nunca volta a usar MEMBERSHIP_ENDPOINT. Se cair em follower, recebe Redirect ao leader (se Removed, é recusado).'
          ),
          makeNode(
            'wk-4',
            'idea',
            'Ingresso via\nMEMBERSHIP_ENDPOINT',
            700,
            115,
            'Faz pedido de ingresso em MEMBERSHIP_ENDPOINT, retentando após cada MEMBERSHIP_TIMEOUT (15s) enquanto permanecer em silêncio.'
          ),
          makeNode(
            'wk-5',
            'idea',
            'Approved → Conecta\nao Leader',
            1080,
            115,
            'Ao ser aprovado, recebe o endpoint do controller leader, conecta-se a ele para receber topologia + atribuições e passa a persistir a topologia no KV local.'
          ),

          // Raia 2: Loop de Ping e Sincronização de Topologia
          makeNode(
            'wk-6',
            'idea',
            'Loop de Ping + Jitter\n(Envia Epoch Local)',
            350,
            360,
            'Variáveis exclusivas dos workers:\n• MEMBERSHIP_PING_INTERVAL: 5s\n• MEMBERSHIP_PING_JITTER: 50..200ms (evita que todos consultem juntos)\n• MEMBERSHIP_PING_TIMEOUT: 2s\nEnvia a versão/epoch da sua topologia local.'
          ),
          makeNode(
            'wk-7',
            'decision',
            'Ping respondeu\ndentro de 2s?',
            700,
            360,
            'Verifica se o ping ao controller respondeu dentro do limite MEMBERSHIP_PING_TIMEOUT (default 2s).'
          ),
          makeNode(
            'wk-8',
            'idea',
            'Marcado Offline\n(Mantém Approved)',
            700,
            600,
            'Falhas de ping marcam o worker como Offline/Unreachable na topologia. Nunca movem automaticamente o estado de admissão para Removed.'
          ),
          makeNode(
            'wk-9',
            'decision',
            'Epoch local está\ndesatualizada?',
            1080,
            360,
            'Com o ping respondido, o controller compara a versão/epoch informada pelo worker com a topologia atual do cluster.'
          ),
          makeNode(
            'wk-10',
            'idea',
            'Recebe Topologia\nAtualizada',
            1450,
            360,
            'Controller responde com a topologia nova (o worker também recebe a topologia atualizada junto com novas atribuições de serviço).'
          ),
          makeNode(
            'wk-11',
            'idea',
            'Segue Online\n(Topologia em Dia)',
            1080,
            600,
            'Liveness renovada sem necessidade de retransmitir a tabela de topologia.'
          ),

          // Raia 3: On-Shutdown
          makeNode(
            'wk-12',
            'idea',
            'Evento: On-Shutdown\n(Dreno Gracioso)',
            350,
            815,
            'Envia aviso best-effort de saída/dreno ao controller para ser marcado imediatamente como Offline/Draining (evitando novas atribuições), mantendo seu status Approved para reconectar normalmente ao reiniciar.'
          ),
        ],
        edges: [
          // Root to 3 lifecycle events
          { id: 'e-wk-0a', source: 'wk-0', target: 'wk-1', sourcePort: 'top', targetPort: 'left' },
          {
            id: 'e-wk-0b',
            source: 'wk-0',
            target: 'wk-6',
            sourcePort: 'right',
            targetPort: 'left',
          },
          {
            id: 'e-wk-0c',
            source: 'wk-0',
            target: 'wk-12',
            sourcePort: 'bottom',
            targetPort: 'left',
          },

          // On-Bootstrap edges
          { id: 'e-wk-1', source: 'wk-1', target: 'wk-2', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-wk-2',
            source: 'wk-2',
            target: 'wk-3',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-wk-3',
            source: 'wk-2',
            target: 'wk-4',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          { id: 'e-wk-4', source: 'wk-4', target: 'wk-5', sourcePort: 'right', targetPort: 'left' },

          // Ping & Topology Sync edges
          { id: 'e-wk-5', source: 'wk-6', target: 'wk-7', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-wk-6',
            source: 'wk-7',
            target: 'wk-8',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-wk-7',
            source: 'wk-7',
            target: 'wk-9',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-wk-8',
            source: 'wk-9',
            target: 'wk-10',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-wk-9',
            source: 'wk-9',
            target: 'wk-11',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
        ],
      },
    ],

    // =========================================================================
    // 4 APRESENTAÇÕES: Jornada Mestre (Mapa → Mergulhos → Retorno) + 3 Focadas
    // =========================================================================
    presentations: [
      {
        id: 'pres-aaron-master',
        name: '1. Jornada Completa (Mapa → Mergulhos)',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-ov-1', viewId: 'view-aaron-overview', nodeId: 'ov-1', linkTo: null },
          { id: 'f-ov-2', viewId: 'view-aaron-overview', nodeId: 'ov-2', linkTo: null },
          {
            id: 'f-ov-3',
            viewId: 'view-aaron-overview',
            nodeId: 'ov-3',
            linkTo: {
              presentationId: 'pres-aaron-ops',
              frameId: 'f-op-1',
            },
          },
          { id: 'f-ov-4', viewId: 'view-aaron-overview', nodeId: 'ov-4', linkTo: null },
          {
            id: 'f-ov-5',
            viewId: 'view-aaron-overview',
            nodeId: 'ov-5',
            linkTo: {
              presentationId: 'pres-aaron-controller',
              frameId: 'f-ct-0',
            },
          },
          {
            id: 'f-ov-6',
            viewId: 'view-aaron-overview',
            nodeId: 'ov-6',
            linkTo: {
              presentationId: 'pres-aaron-worker',
              frameId: 'f-wk-0',
            },
          },
          { id: 'f-ov-7', viewId: 'view-aaron-overview', nodeId: 'ov-7', linkTo: null },
        ],
      },
      {
        id: 'pres-aaron-ops',
        name: '2. Admissão, Silêncio & Operação',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-op-1', viewId: 'view-aaron-ops', nodeId: 'op-1', linkTo: null },
          { id: 'f-op-2', viewId: 'view-aaron-ops', nodeId: 'op-2', linkTo: null },
          { id: 'f-op-3', viewId: 'view-aaron-ops', nodeId: 'op-3', linkTo: null },
          { id: 'f-op-4', viewId: 'view-aaron-ops', nodeId: 'op-4', linkTo: null },
          { id: 'f-op-5', viewId: 'view-aaron-ops', nodeId: 'op-5', linkTo: null },
          { id: 'f-op-6', viewId: 'view-aaron-ops', nodeId: 'op-6', linkTo: null },
          { id: 'f-op-7', viewId: 'view-aaron-ops', nodeId: 'op-7', linkTo: null },
          { id: 'f-op-8', viewId: 'view-aaron-ops', nodeId: 'op-8', linkTo: null },
          { id: 'f-op-9', viewId: 'view-aaron-ops', nodeId: 'op-9', linkTo: null },
          // Re-anchor at decision op-6 before following the Approved branch
          { id: 'f-op-6b', viewId: 'view-aaron-ops', nodeId: 'op-6', linkTo: null },
          { id: 'f-op-10', viewId: 'view-aaron-ops', nodeId: 'op-10', linkTo: null },
          { id: 'f-op-11', viewId: 'view-aaron-ops', nodeId: 'op-11', linkTo: null },
        ],
      },
      {
        id: 'pres-aaron-controller',
        name: '3. Ciclo de Vida — Controller (Dev)',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-ct-0', viewId: 'view-aaron-controller', nodeId: 'ct-0', linkTo: null },
          // Raia 1: On-Bootstrap
          { id: 'f-ct-1', viewId: 'view-aaron-controller', nodeId: 'ct-1', linkTo: null },
          { id: 'f-ct-2', viewId: 'view-aaron-controller', nodeId: 'ct-2', linkTo: null },
          { id: 'f-ct-3', viewId: 'view-aaron-controller', nodeId: 'ct-3', linkTo: null },
          { id: 'f-ct-2b', viewId: 'view-aaron-controller', nodeId: 'ct-2', linkTo: null },
          { id: 'f-ct-4', viewId: 'view-aaron-controller', nodeId: 'ct-4', linkTo: null },
          { id: 'f-ct-5', viewId: 'view-aaron-controller', nodeId: 'ct-5', linkTo: null },
          { id: 'f-ct-6', viewId: 'view-aaron-controller', nodeId: 'ct-6', linkTo: null },
          // Raia 2: On-Connection
          { id: 'f-ct-7', viewId: 'view-aaron-controller', nodeId: 'ct-7', linkTo: null },
          { id: 'f-ct-8', viewId: 'view-aaron-controller', nodeId: 'ct-8', linkTo: null },
          { id: 'f-ct-9', viewId: 'view-aaron-controller', nodeId: 'ct-9', linkTo: null },
          { id: 'f-ct-10', viewId: 'view-aaron-controller', nodeId: 'ct-10', linkTo: null },
          { id: 'f-ct-11', viewId: 'view-aaron-controller', nodeId: 'ct-11', linkTo: null },
          { id: 'f-ct-10b', viewId: 'view-aaron-controller', nodeId: 'ct-10', linkTo: null },
          { id: 'f-ct-12', viewId: 'view-aaron-controller', nodeId: 'ct-12', linkTo: null },
          { id: 'f-ct-13', viewId: 'view-aaron-controller', nodeId: 'ct-13', linkTo: null },
          { id: 'f-ct-12b', viewId: 'view-aaron-controller', nodeId: 'ct-12', linkTo: null },
          { id: 'f-ct-14', viewId: 'view-aaron-controller', nodeId: 'ct-14', linkTo: null },
          { id: 'f-ct-15', viewId: 'view-aaron-controller', nodeId: 'ct-15', linkTo: null },
          { id: 'f-ct-16', viewId: 'view-aaron-controller', nodeId: 'ct-16', linkTo: null },
          // Raia 3: On-Shutdown
          { id: 'f-ct-17', viewId: 'view-aaron-controller', nodeId: 'ct-17', linkTo: null },
        ],
      },
      {
        id: 'pres-aaron-worker',
        name: '4. Ciclo de Vida — Worker (Dev)',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-wk-0', viewId: 'view-aaron-worker', nodeId: 'wk-0', linkTo: null },
          // Raia 1: On-Bootstrap
          { id: 'f-wk-1', viewId: 'view-aaron-worker', nodeId: 'wk-1', linkTo: null },
          { id: 'f-wk-2', viewId: 'view-aaron-worker', nodeId: 'wk-2', linkTo: null },
          { id: 'f-wk-3', viewId: 'view-aaron-worker', nodeId: 'wk-3', linkTo: null },
          { id: 'f-wk-2b', viewId: 'view-aaron-worker', nodeId: 'wk-2', linkTo: null },
          { id: 'f-wk-4', viewId: 'view-aaron-worker', nodeId: 'wk-4', linkTo: null },
          { id: 'f-wk-5', viewId: 'view-aaron-worker', nodeId: 'wk-5', linkTo: null },
          // Raia 2: Loop de Ping
          { id: 'f-wk-6', viewId: 'view-aaron-worker', nodeId: 'wk-6', linkTo: null },
          { id: 'f-wk-7', viewId: 'view-aaron-worker', nodeId: 'wk-7', linkTo: null },
          { id: 'f-wk-8', viewId: 'view-aaron-worker', nodeId: 'wk-8', linkTo: null },
          { id: 'f-wk-7b', viewId: 'view-aaron-worker', nodeId: 'wk-7', linkTo: null },
          { id: 'f-wk-9', viewId: 'view-aaron-worker', nodeId: 'wk-9', linkTo: null },
          { id: 'f-wk-10', viewId: 'view-aaron-worker', nodeId: 'wk-10', linkTo: null },
          { id: 'f-wk-11', viewId: 'view-aaron-worker', nodeId: 'wk-11', linkTo: null },
          // Raia 3: On-Shutdown
          { id: 'f-wk-12', viewId: 'view-aaron-worker', nodeId: 'wk-12', linkTo: null },
        ],
      },
    ],
  }
}
