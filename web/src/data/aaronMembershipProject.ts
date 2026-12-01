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
      // 1. Visão Geral (Produto / Arquitetura)
      {
        id: 'view-aaron-overview',
        name: 'Visão Geral',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'ov-1',
            'idea',
            'Membership (Aaron)',
            0,
            0,
            'Garante que todos os nós em uma rede comum se alcancem e façam RPC entre si. Cada nó possui ID, IP, nome do serviço, capabilities (tags) e endpoint.'
          ),
          makeNode(
            'ov-2',
            'idea',
            'QUIC + mTLS 1.3',
            300,
            0,
            'Toda comunicação de membership usa QUIC com mTLS 1.3, validando se o certificado do par foi assinado pela mesma CA do cluster e se os domínios coincidem.'
          ),
          makeNode(
            'ov-3',
            'decision',
            'É Controller?',
            610,
            0,
            'No Aaron existem dois papéis de membros: Controllers (tag service:controller) e Workers (tag service:<nome_do_servico>).'
          ),
          makeNode(
            'ov-4',
            'idea',
            'Controller (Raft)',
            940,
            0,
            'Compõe o plano de controle do cluster. Tabela de topologia com consistência forte e liveness controlados integralmente via Raft.'
          ),
          makeNode(
            'ov-5',
            'idea',
            'Worker (Pings)',
            610,
            230,
            'Executa serviços simples ou subclusters com sharding (service:<nome>). Liveness por pings periódicos ao controller e topologia eventualmente consistente.'
          ),
          makeNode(
            'ov-6',
            'idea',
            'Topologia Local (KV)',
            940,
            230,
            'Semelhante a uma tabela ARP distribuída. Persistida no KV interno de cada nó; bootstrap de cluster pertence ao módulo de cluster.'
          ),
          makeNode(
            'ov-7',
            'idea',
            'Admissão ≠ Liveness',
            1270,
            115,
            'Admissão (Raft): Known, Approved ou Removed.\nLiveness: Online, Offline ou Draining.\nFalhas de ping ou shutdown gracioso nunca movem Approved para Removed.'
          ),
        ],
        edges: [
          { id: 'e-ov-1', source: 'ov-1', target: 'ov-2', sourcePort: 'right', targetPort: 'left' },
          { id: 'e-ov-2', source: 'ov-2', target: 'ov-3', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-ov-3',
            source: 'ov-3',
            target: 'ov-4',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ov-4',
            source: 'ov-3',
            target: 'ov-5',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          { id: 'e-ov-5', source: 'ov-4', target: 'ov-6', sourcePort: 'bottom', targetPort: 'top' },
          { id: 'e-ov-6', source: 'ov-5', target: 'ov-6', sourcePort: 'right', targetPort: 'left' },
          { id: 'e-ov-7', source: 'ov-4', target: 'ov-7', sourcePort: 'right', targetPort: 'left' },
          { id: 'e-ov-8', source: 'ov-6', target: 'ov-7', sourcePort: 'right', targetPort: 'left' },
        ],
      },

      // 2. Controller (Dev)
      {
        id: 'view-aaron-controller',
        name: 'Controller (Dev)',
        createdAt: now,
        updatedAt: now,
        nodes: [
          // Track A: On-Bootstrap
          makeNode(
            'ct-1',
            'idea',
            'Controller: On-Bootstrap',
            0,
            0,
            'Tag estática: service:controller. Não executa loop de ping de membership (liveness é 100% via Raft). Ao iniciar, consulta o KV interno.'
          ),
          makeNode(
            'ct-2',
            'decision',
            'Já fez parte do cluster?',
            320,
            0,
            'Verifica na topologia persistida no KV local se já pertenceu a um cluster anteriormente.'
          ),
          makeNode(
            'ct-3',
            'idea',
            'Reconecta via KV (Backoff)',
            670,
            0,
            'Tenta indefinidamente (com backoff) apenas nos controllers salvos no KV. Nunca volta a usar MEMBERSHIP_ENDPOINT. Se cair em follower, descobre o leader.'
          ),
          makeNode(
            'ct-4',
            'decision',
            'MEMBERSHIP_ENDPOINT?',
            320,
            235,
            'Para um controller novo, verifica se a variável MEMBERSHIP_ENDPOINT está configurada para solicitar ingresso.'
          ),
          makeNode(
            'ct-5',
            'idea',
            'Solicita ingresso (Known)',
            670,
            235,
            'Pede ingresso no cluster existente, entra como Known no Raft e aguarda aprovação manual (Approved) com retentativas a cada MEMBERSHIP_TIMEOUT (15s).'
          ),
          makeNode(
            'ct-6',
            'idea',
            'Espera passiva',
            320,
            455,
            'Não inicializa o cluster sozinho. Aguarda o módulo de cluster executar o bootstrap e popular a topologia local.'
          ),

          // Track B: On-Connection & On-Shutdown
          makeNode(
            'ct-7',
            'idea',
            'On-Connection\n(0.0.0.0:19000)',
            0,
            710,
            'Escuta em MEMBERSHIP_ADDR (default 0.0.0.0:19000) via QUIC com mTLS 1.3 validando CA e domínio do cluster.'
          ),
          makeNode(
            'ct-8',
            'decision',
            'Cluster inicializado?',
            320,
            710,
            'Verifica se o cluster já foi inicializado pelo módulo de cluster antes de aceitar ou registrar qualquer nó.'
          ),
          makeNode(
            'ct-9',
            'idea',
            'Regra de Silêncio (15s)',
            320,
            955,
            'Nenhuma resposta é enviada. A conexão permanece em silêncio e é encerrada ao atingir MEMBERSHIP_TIMEOUT (default 15s).'
          ),
          makeNode(
            'ct-10',
            'decision',
            'Status é Approved?',
            670,
            710,
            'Nó novo é registrado como Known no Raft (followers encaminham internamente ao leader mantendo silêncio). Known e Removed caem na regra de silêncio.'
          ),
          makeNode(
            'ct-11',
            'decision',
            'Este nó é o Leader?',
            1020,
            710,
            'Apenas nós Approved recebem resposta. Followers nunca redirecionam nós Known ou Removed.'
          ),
          makeNode(
            'ct-12',
            'idea',
            'Resposta Unificada\n(Endpoint Leader)',
            1370,
            710,
            'No leader: devolve resposta unificada (controller ou worker) contendo apenas o endpoint do leader. Topologia, Raft e atribuições vêm depois.'
          ),
          makeNode(
            'ct-13',
            'idea',
            'Redirect para Leader',
            1020,
            955,
            'No follower: responde Redirect apontando ao leader, garantindo confirmação linearizável.'
          ),
          makeNode(
            'ct-14',
            'idea',
            'On-Shutdown',
            1370,
            955,
            'Encerra o listener de membership de forma limpa. A transferência de liderança Raft é responsabilidade do módulo de cluster.'
          ),
        ],
        edges: [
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
            target: 'ct-9',
            sourcePort: 'bottom',
            targetPort: 'right',
            branch: 'no',
          },
          {
            id: 'e-ct-10',
            source: 'ct-10',
            target: 'ct-11',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-11',
            source: 'ct-11',
            target: 'ct-12',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-ct-12',
            source: 'ct-11',
            target: 'ct-13',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          { id: 'e-ct-13', source: 'ct-12', target: 'ct-14', sourcePort: 'bottom', targetPort: 'top' },
        ],
      },

      // 3. Worker (Dev)
      {
        id: 'view-aaron-worker',
        name: 'Worker (Dev)',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'wk-1',
            'idea',
            'Worker: On-Bootstrap',
            0,
            0,
            'Executa serviços simples ou subclusters com sharding via tag service:<nome_do_servico>. Consulta o KV interno ao iniciar.'
          ),
          makeNode(
            'wk-2',
            'decision',
            'Já fez parte do cluster?',
            320,
            0,
            'Verifica na topologia local (KV) se já possui controllers salvos.'
          ),
          makeNode(
            'wk-3',
            'idea',
            'Reconecta via KV (Backoff)',
            670,
            0,
            'Tenta indefinidamente apenas nos controllers do KV. Nunca volta a usar MEMBERSHIP_ENDPOINT. Recebe Redirect para o leader se cair em follower.'
          ),
          makeNode(
            'wk-4',
            'idea',
            'Ingresso via\nMEMBERSHIP_ENDPOINT',
            320,
            235,
            'Solicita ingresso em MEMBERSHIP_ENDPOINT (retentando após MEMBERSHIP_TIMEOUT = 15s enquanto em silêncio). Ao ser Approved, conecta ao leader.'
          ),
          makeNode(
            'wk-5',
            'idea',
            'Ping + Jitter + Epoch',
            1010,
            115,
            'Envia pings periódicos ao controller:\n• MEMBERSHIP_PING_INTERVAL: 5s\n• MEMBERSHIP_PING_JITTER: 50..200ms\n• MEMBERSHIP_PING_TIMEOUT: 2s\nInforma a versão/epoch da topologia local.'
          ),
          makeNode(
            'wk-6',
            'decision',
            'Topologia desatualizada?',
            1350,
            115,
            'Controller compara a epoch enviada pelo worker com a versão atual do cluster.'
          ),
          makeNode(
            'wk-7',
            'idea',
            'Recebe Topologia Nova',
            1690,
            115,
            'Controller devolve a topologia atualizada (que também pode vir acoplada a novas atribuições de serviço).'
          ),
          makeNode(
            'wk-8',
            'idea',
            'Falha de Ping → Offline',
            1350,
            345,
            'Falhas de ping marcam o worker como Offline/Unreachable na topologia. Nunca alteram o estado de admissão de Approved para Removed.'
          ),
          makeNode(
            'wk-9',
            'idea',
            'On-Shutdown Gracioso',
            1690,
            345,
            'Envia aviso best-effort de saída/dreno ao controller → marcado como Offline/Draining (evita novas atribuições) mantendo Approved para reconexão.'
          ),
        ],
        edges: [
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
          { id: 'e-wk-4', source: 'wk-3', target: 'wk-5', sourcePort: 'right', targetPort: 'left' },
          { id: 'e-wk-5', source: 'wk-4', target: 'wk-5', sourcePort: 'right', targetPort: 'bottom' },
          { id: 'e-wk-6', source: 'wk-5', target: 'wk-6', sourcePort: 'right', targetPort: 'left' },
          {
            id: 'e-wk-7',
            source: 'wk-6',
            target: 'wk-7',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-wk-8',
            source: 'wk-6',
            target: 'wk-8',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          { id: 'e-wk-9', source: 'wk-7', target: 'wk-9', sourcePort: 'bottom', targetPort: 'top' },
        ],
      },

      // 4. Operação & Suporte
      {
        id: 'view-aaron-ops',
        name: 'Operação & Suporte',
        createdAt: now,
        updatedAt: now,
        nodes: [
          makeNode(
            'op-1',
            'idea',
            'Nó sem resposta\n(Silêncio 15s)',
            0,
            0,
            'Fluxo de diagnóstico quando um nó novo ou existente não consegue ingressar ou reconectar no cluster.'
          ),
          makeNode(
            'op-2',
            'decision',
            'mTLS (CA + Domínio) OK?',
            320,
            0,
            'Valide se o certificado foi assinado pela mesma CA do cluster e se o domínio coincide.'
          ),
          makeNode(
            'op-3',
            'idea',
            'Corrigir Certificado / CA',
            320,
            235,
            'Sem mTLS 1.3 válido a conexão QUIC é rejeitada antes de entrar no estado Known.'
          ),
          makeNode(
            'op-4',
            'decision',
            'Status é Known?',
            670,
            0,
            'Consulte o controller leader via CLI/API administrativa. Nós autenticados aguardam aprovação manual em Known.'
          ),
          makeNode(
            'op-5',
            'idea',
            'Aprovar via CLI/API\n(→ Approved)',
            1020,
            0,
            'Aprovação replicada no Raft (sobrevive a failover). O nó recebe o endpoint do leader na conexão estacionada ou no próximo retry.'
          ),
          makeNode(
            'op-6',
            'decision',
            'Status é Removed?',
            670,
            235,
            'Nós banidos/removidos pelo operador são ignorados pelos controllers mesmo com topologia antiga no KV.'
          ),
          makeNode(
            'op-7',
            'idea',
            'Nó Banido (Removed)',
            1020,
            235,
            'Pedidos de ingresso, reconexões e pings são recusados/ignorados. Requer ação administrativa explícita.'
          ),
          makeNode(
            'op-8',
            'idea',
            'Approved + Offline/Draining',
            670,
            455,
            'Admissão segue Approved. Verificar rede, pings (5s / timeout 2s) ou se houve shutdown gracioso. Ao subir, reconecta normalmente.'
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
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-op-5',
            source: 'op-4',
            target: 'op-6',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
          {
            id: 'e-op-6',
            source: 'op-6',
            target: 'op-7',
            sourcePort: 'right',
            targetPort: 'left',
            branch: 'yes',
          },
          {
            id: 'e-op-7',
            source: 'op-6',
            target: 'op-8',
            sourcePort: 'bottom',
            targetPort: 'top',
            branch: 'no',
          },
        ],
      },
    ],

    // 3 Linked Presentations across all 4 Views
    presentations: [
      {
        id: 'pres-aaron-overview',
        name: '1. Visão Geral (Executivo)',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-ov-1', viewId: 'view-aaron-overview', nodeId: 'ov-1', linkTo: null },
          { id: 'f-ov-2', viewId: 'view-aaron-overview', nodeId: 'ov-2', linkTo: null },
          { id: 'f-ov-3', viewId: 'view-aaron-overview', nodeId: 'ov-3', linkTo: null },
          { id: 'f-ov-4', viewId: 'view-aaron-overview', nodeId: 'ov-4', linkTo: null },
          { id: 'f-ov-5', viewId: 'view-aaron-overview', nodeId: 'ov-5', linkTo: null },
          { id: 'f-ov-6', viewId: 'view-aaron-overview', nodeId: 'ov-6', linkTo: null },
          {
            id: 'f-ov-7',
            viewId: 'view-aaron-overview',
            nodeId: 'ov-7',
            linkTo: {
              presentationId: 'pres-aaron-controller',
              frameId: 'f-ct-1',
            },
          },
        ],
      },
      {
        id: 'pres-aaron-controller',
        name: '2. Deep Dive — Controller',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-ct-1', viewId: 'view-aaron-controller', nodeId: 'ct-1', linkTo: null },
          { id: 'f-ct-2', viewId: 'view-aaron-controller', nodeId: 'ct-2', linkTo: null },
          { id: 'f-ct-3', viewId: 'view-aaron-controller', nodeId: 'ct-3', linkTo: null },
          { id: 'f-ct-4', viewId: 'view-aaron-controller', nodeId: 'ct-4', linkTo: null },
          { id: 'f-ct-5', viewId: 'view-aaron-controller', nodeId: 'ct-5', linkTo: null },
          { id: 'f-ct-6', viewId: 'view-aaron-controller', nodeId: 'ct-6', linkTo: null },
          { id: 'f-ct-7', viewId: 'view-aaron-controller', nodeId: 'ct-7', linkTo: null },
          { id: 'f-ct-8', viewId: 'view-aaron-controller', nodeId: 'ct-8', linkTo: null },
          { id: 'f-ct-9', viewId: 'view-aaron-controller', nodeId: 'ct-9', linkTo: null },
          { id: 'f-ct-10', viewId: 'view-aaron-controller', nodeId: 'ct-10', linkTo: null },
          { id: 'f-ct-11', viewId: 'view-aaron-controller', nodeId: 'ct-11', linkTo: null },
          { id: 'f-ct-12', viewId: 'view-aaron-controller', nodeId: 'ct-12', linkTo: null },
          { id: 'f-ct-13', viewId: 'view-aaron-controller', nodeId: 'ct-13', linkTo: null },
          {
            id: 'f-ct-14',
            viewId: 'view-aaron-controller',
            nodeId: 'ct-14',
            linkTo: {
              presentationId: 'pres-aaron-worker-ops',
              frameId: 'f-wk-1',
            },
          },
        ],
      },
      {
        id: 'pres-aaron-worker-ops',
        name: '3. Worker & Suporte (Multi-View)',
        createdAt: now,
        updatedAt: now,
        frames: [
          { id: 'f-wk-1', viewId: 'view-aaron-worker', nodeId: 'wk-1', linkTo: null },
          { id: 'f-wk-2', viewId: 'view-aaron-worker', nodeId: 'wk-2', linkTo: null },
          { id: 'f-wk-3', viewId: 'view-aaron-worker', nodeId: 'wk-3', linkTo: null },
          { id: 'f-wk-4', viewId: 'view-aaron-worker', nodeId: 'wk-4', linkTo: null },
          { id: 'f-wk-5', viewId: 'view-aaron-worker', nodeId: 'wk-5', linkTo: null },
          { id: 'f-wk-6', viewId: 'view-aaron-worker', nodeId: 'wk-6', linkTo: null },
          { id: 'f-wk-7', viewId: 'view-aaron-worker', nodeId: 'wk-7', linkTo: null },
          { id: 'f-wk-8', viewId: 'view-aaron-worker', nodeId: 'wk-8', linkTo: null },
          { id: 'f-wk-9', viewId: 'view-aaron-worker', nodeId: 'wk-9', linkTo: null },
          // Seamless multi-view transition right into Operação & Suporte
          { id: 'f-op-1', viewId: 'view-aaron-ops', nodeId: 'op-1', linkTo: null },
          { id: 'f-op-2', viewId: 'view-aaron-ops', nodeId: 'op-2', linkTo: null },
          { id: 'f-op-3', viewId: 'view-aaron-ops', nodeId: 'op-4', linkTo: null },
          { id: 'f-op-4', viewId: 'view-aaron-ops', nodeId: 'op-5', linkTo: null },
          { id: 'f-op-5', viewId: 'view-aaron-ops', nodeId: 'op-6', linkTo: null },
          { id: 'f-op-6', viewId: 'view-aaron-ops', nodeId: 'op-8', linkTo: null },
        ],
      },
    ],
  }
}
