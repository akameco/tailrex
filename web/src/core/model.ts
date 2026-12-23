export type PaneTarget = {
  sessionId: string;
  windowId: string;
  blockId: string;
};

export type LayoutSplit = {
  split_id?: string;
  direction: string;
  ratio?: number;
  before?: LayoutNode;
  after?: LayoutNode;
};

export type LayoutNode = {
  rect?: number[];
  block_id?: string;
  split?: LayoutSplit;
  children?: LayoutNode[];
  before?: LayoutNode;
  after?: LayoutNode;
  first?: LayoutNode;
  second?: LayoutNode;
};

export type BlockAvailability = {
  state: string;
  reason: string;
  message?: string;
  retry_at?: string;
};

export type BlockInfo = {
  block_id: string;
  label?: string;
  creator_name?: string;
  flavor?: string;
  host_id?: string;
  host?: string | null;
  owner?: string | null;
  ui?: string[] | null;
  drag?: boolean;
  drop?: string[] | null;
  availability?: BlockAvailability | null;
};

export type BlockActionSpec = {
  name: string;
  title: string;
  description?: string;
  category?: string;
  keywords?: string;
  repeats?: boolean;
  args?: unknown;
};

export type BlockMethodSpec = {
  description?: string;
  input_schema?: Record<string, unknown>;
  output_schema?: Record<string, unknown>;
  actions?: BlockActionSpec[] | null;
};

export type BlockOpenSpec = {
  types?: string[] | null;
  rank?: string;
  many?: boolean;
};

export type BlockFlavorInfo = {
  name: string;
  flavor: string;
  title: string;
  description?: string;
  options_schema?: Record<string, unknown>;
  ui?: string[] | null;
  drag?: boolean;
  drop?: string[] | null;
  open?: BlockOpenSpec[] | null;
};

export type BlockCreatorInfo = {
  name: string;
  title: string;
  description?: string;
  host_id?: string;
  plugin?: string;
  availability?: BlockAvailability | null;
  flavors?: BlockFlavorInfo[] | null;
  api?: {
    methods?: Record<string, BlockMethodSpec>;
    events?: Record<string, unknown>;
  };
};

export type ServerPluginInfo = {
  name: string;
  availability?: BlockAvailability | null;
  pid?: number;
  version?: string;
};

export type ServerVersionInfo = {
  rex_version: string;
  platform?: string;
  commit?: string;
  api_revision?: number;
  api_min_revision?: number;
};

export type RexHostInfo = {
  id?: string;
  label: string;
  endpoints?: string[] | null;
  icon?: string;
  host_id?: string;
};

export type WindowView = {
  window_id: string;
  label?: string;
  focused_block_id?: string;
  layers?: {
    layer_id: string;
    kind: string;
    bounds?: number[];
    state?: string;
    layout?: LayoutNode;
    blocks?: BlockInfo[];
  }[];
};

export type SessionView = {
  revision: number;
  session_id: string;
  label: string;
  active_window_id?: string;
  windows: WindowView[];
};

export type ProcessEntry = {
  pid: number;
  name: string;
  argv0?: string;
  invoked_path?: string;
  path?: string;
  script?: string;
  cwd?: string;
};

export type BlockProcess = {
  foreground?: ProcessEntry | null;
  child?: ProcessEntry | null;
  ancestors?: ProcessEntry[] | null;
};

export type ProgramStatus = {
  status: string;
  title?: string;
  msg?: string;
  kind?: string;
  app?: string;
  progress?: number | null;
  updatedAt?: string;
};

export type IdleStatus = ProgramStatus & { ownerPid?: number };

export const isReporterRunning = (
  { ownerPid }: IdleStatus,
  process: BlockProcess | undefined,
): boolean =>
  ownerPid === undefined ||
  [process?.foreground, process?.child, ...(process?.ancestors ?? [])].some(
    (entry) => entry?.pid === ownerPid,
  );

export type SessionEntry = {
  session_id: string;
  label: string;
  view: SessionView | null;
};

export const windowBlocks = (window: WindowView): BlockInfo[] =>
  (window.layers ?? []).flatMap((layer) => layer.blocks ?? []);

function* layoutOrder(node: LayoutNode | undefined): Generator<string> {
  if (!node) return;
  if (node.block_id) yield node.block_id;
  for (const child of [
    ...(node.children ?? []),
    node.split?.before,
    node.split?.after,
    node.before,
    node.after,
    node.first,
    node.second,
  ]) {
    yield* layoutOrder(child);
  }
}

const orderedBlocksCache = new WeakMap<WindowView, BlockInfo[]>();

export function orderedBlocks(window: WindowView): BlockInfo[] {
  const cached = orderedBlocksCache.get(window);
  if (cached) return cached;
  const blocks = windowBlocks(window);
  const byId = new Map(blocks.map((block) => [block.block_id, block]));
  const laidOut = new Set(
    (window.layers ?? [])
      .flatMap((layer) => [...layoutOrder(layer.layout)])
      .filter((id) => byId.has(id)),
  );
  const ordered = [
    ...[...laidOut].map((id) => byId.get(id)!),
    ...blocks.filter((block) => !laidOut.has(block.block_id)),
  ];
  orderedBlocksCache.set(window, ordered);
  return ordered;
}
