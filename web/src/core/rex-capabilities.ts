import type {
  BlockActionSpec,
  BlockCreatorInfo,
  BlockFlavorInfo,
  BlockInfo,
  BlockMethodSpec,
  RexHostInfo,
  ServerPluginInfo,
} from "./model";

export const TERMINAL_CREATOR = "com.superlogical.terminal";
export const SHELL_FLAVOR = "com.superlogical.terminal.shell";
export const FS_CREATOR = "com.superlogical.fs";
export const FS_BROWSER_FLAVOR = "com.superlogical.fs.browser";
export const VIEWER_CREATOR = "com.superlogical.viewer";
export const FILE_VIEWER_FLAVOR = "com.superlogical.viewer.file";
export const AUDIO_CREATOR = "com.superlogical.audio";
export const TUNNEL_CREATOR = "com.superlogical.tunnel";

const REX_1_0_API_REVISION = 31;

const LEGACY_TERMINAL_METHODS = new Set([
  "program_status",
  "process",
  "ports",
  "title",
  "clear",
  "reset",
  "resize",
  "set_theme",
  "write",
  "download_begin",
  "upload_begin",
  "format",
  "list_dir",
  "pwd",
  "size",
  "modes",
  "clipboard_read",
  "blob_read",
]);

const INTERNAL_BLOCK_METHODS = new Set([
  "drag",
  "drop",
  "open",
  "download_begin",
  "upload_begin",
  "selected",
  "blob_read",
  "clipboard_read",
  "resize",
  "set_theme",
  "size",
  "modes",
  "input_mode",
  "input",
  "write",
  "format",
  "ports",
  "process",
  "program_resume_records",
  "program_status",
  "pwd",
  "title",
  "list_dir",
]);

const FLAVOR_SORT_ORDER = new Map<string, number>([
  [SHELL_FLAVOR, 0],
  [FS_BROWSER_FLAVOR, 1],
  [FILE_VIEWER_FLAVOR, 2],
]);

export type CatalogFlavorEntry = {
  creator: BlockCreatorInfo;
  flavor: BlockFlavorInfo;
};

export type BlockCatalog = {
  generation: number;
  creators: Map<string, BlockCreatorInfo>;
  flavors: Map<string, CatalogFlavorEntry>;
};

export const EMPTY_BLOCK_CATALOG: BlockCatalog = {
  generation: -1,
  creators: new Map(),
  flavors: new Map(),
};

export type BlockCreatorListResponse = {
  generation?: number;
  creators?: BlockCreatorInfo[] | null;
};

export function createBlockCatalog(
  response: BlockCreatorListResponse | null | undefined,
): BlockCatalog {
  const creators = new Map<string, BlockCreatorInfo>();
  const flavors = new Map<string, CatalogFlavorEntry>();
  for (const creator of response?.creators ?? []) {
    if (!creator?.name) continue;
    creators.set(creator.name, creator);
    for (const flavor of creator.flavors ?? []) {
      if (!flavor?.flavor) continue;
      flavors.set(flavor.flavor, { creator, flavor });
    }
  }
  return {
    generation:
      typeof response?.generation === "number" ? response.generation : 0,
    creators,
    flavors,
  };
}

export const isStandardTerminalBlock = (
  block: Pick<BlockInfo, "creator_name"> | null | undefined,
): boolean => !block?.creator_name || block.creator_name === TERMINAL_CREATOR;

export function blockCreatorOf(
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  catalog: BlockCatalog,
): BlockCreatorInfo | undefined {
  if (!block) return undefined;
  if (block.creator_name) {
    const byName = catalog.creators.get(block.creator_name);
    if (byName) return byName;
  }
  if (block.flavor) return catalog.flavors.get(block.flavor)?.creator;
  return undefined;
}

export function blockFlavorOf(
  block: Pick<BlockInfo, "flavor"> | null | undefined,
  catalog: BlockCatalog,
): BlockFlavorInfo | undefined {
  if (!block?.flavor) return undefined;
  return catalog.flavors.get(block.flavor)?.flavor;
}

export function blockSupportsTerminalUi(
  block: Pick<BlockInfo, "creator_name" | "flavor" | "ui"> | null | undefined,
  catalog: BlockCatalog,
): boolean {
  if (!block) return false;
  if (Array.isArray(block.ui)) return block.ui.includes("terminal");
  const flavorUi = blockFlavorOf(block, catalog)?.ui;
  if (Array.isArray(flavorUi)) return flavorUi.includes("terminal");
  return isStandardTerminalBlock(block);
}

export function blockHasMethod(
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  method: string,
  catalog: BlockCatalog,
): boolean {
  if (!block) return false;
  const creator = blockCreatorOf(block, catalog);
  if (creator?.api?.methods) return Object.hasOwn(creator.api.methods, method);
  return isStandardTerminalBlock(block) && LEGACY_TERMINAL_METHODS.has(method);
}

export function blockDropTypes(
  block: Pick<BlockInfo, "creator_name" | "flavor" | "drop"> | null | undefined,
  catalog: BlockCatalog,
): string[] {
  if (!block || !blockHasMethod(block, "drop", catalog)) return [];
  if (Array.isArray(block.drop)) return block.drop;
  const flavorDrop = blockFlavorOf(block, catalog)?.drop;
  return Array.isArray(flavorDrop) ? flavorDrop : [];
}

function flavorHasTerminalUi(entry: CatalogFlavorEntry): boolean {
  if (Array.isArray(entry.flavor.ui))
    return entry.flavor.ui.includes("terminal");
  return entry.flavor.flavor === SHELL_FLAVOR;
}

export function creatableTerminalFlavors(
  catalog: BlockCatalog,
): CatalogFlavorEntry[] {
  const list = [...catalog.flavors.values()].filter(flavorHasTerminalUi);
  if (list.length === 0) return [];
  return list.sort((a, b) => {
    const rankA = FLAVOR_SORT_ORDER.get(a.flavor.flavor) ?? 100;
    const rankB = FLAVOR_SORT_ORDER.get(b.flavor.flavor) ?? 100;
    if (rankA !== rankB) return rankA - rankB;
    return a.flavor.title.localeCompare(b.flavor.title);
  });
}

export const hasExtendedBlocks = (catalog: BlockCatalog): boolean =>
  creatableTerminalFlavors(catalog).some(
    (entry) => entry.flavor.flavor !== SHELL_FLAVOR,
  );

export function supportsOpenItems(
  negotiatedApiRevision: number,
  catalog: BlockCatalog,
): boolean {
  if (negotiatedApiRevision <= REX_1_0_API_REVISION) return false;
  for (const { flavor } of catalog.flavors.values()) {
    if (Array.isArray(flavor.open) && flavor.open.length > 0) return true;
  }
  return false;
}

export const supportsTerminalInput = (
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  catalog: BlockCatalog,
): boolean => blockHasMethod(block, "input", catalog);

export const supportsFsSelected = (
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  catalog: BlockCatalog,
): boolean =>
  block?.flavor === FS_BROWSER_FLAVOR &&
  blockHasMethod(block, "selected", catalog);

export const supportsFsUpload = (
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  catalog: BlockCatalog,
): boolean =>
  block?.flavor === FS_BROWSER_FLAVOR &&
  blockHasMethod(block, "upload_begin", catalog);

export const supportsPluginRestart = (
  negotiatedApiRevision: number,
  plugins: readonly ServerPluginInfo[],
): boolean =>
  negotiatedApiRevision > REX_1_0_API_REVISION && plugins.length > 0;

export const supportsMultiHost = (
  negotiatedApiRevision: number,
  hosts: readonly RexHostInfo[],
): boolean => negotiatedApiRevision > REX_1_0_API_REVISION && hosts.length > 0;

export const isRemoteBlock = (
  block: Pick<BlockInfo, "host_id"> | null | undefined,
  localHostId: string | null,
): boolean =>
  Boolean(block?.host_id && localHostId && block.host_id !== localHostId);

export function hostLabelForBlock(
  block: Pick<BlockInfo, "host" | "host_id"> | null | undefined,
  hosts: readonly RexHostInfo[],
  localHostId: string | null,
): string | null {
  if (!isRemoteBlock(block, localHostId)) return null;
  const matched = hosts.find(
    (host) =>
      (block?.host && host.id === block.host) ||
      (block?.host_id && host.host_id === block.host_id),
  );
  return matched?.label ?? "remote";
}

export const shouldReflowBlock = (
  reflowSetting: boolean,
  block: Pick<BlockInfo, "creator_name"> | null | undefined,
): boolean => reflowSetting && isStandardTerminalBlock(block);

export const blockPluginName = (
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  catalog: BlockCatalog,
): string | null => blockCreatorOf(block, catalog)?.plugin ?? null;

export const blockDisplayTitle = (
  block:
    Pick<BlockInfo, "creator_name" | "flavor" | "label"> | null | undefined,
  catalog: BlockCatalog,
): string | undefined => {
  if (!block) return undefined;
  return (
    blockFlavorOf(block, catalog)?.title ??
    blockCreatorOf(block, catalog)?.title ??
    (block.label || undefined)
  );
};

export type ResolvedBlockAction = {
  fullActionName: string;
  method: string;
  action: BlockActionSpec;
};

export type CallableBlockMethod = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
};

export function collectBlockActions(
  block: Pick<BlockInfo, "creator_name" | "flavor"> | null | undefined,
  catalog: BlockCatalog,
  blockMethodsOverride?: Record<string, BlockMethodSpec>,
): { actions: ResolvedBlockAction[]; methods: CallableBlockMethod[] } {
  if (!block) return { actions: [], methods: [] };
  const creator = blockCreatorOf(block, catalog);
  const creatorName = creator?.name ?? block.creator_name ?? "";
  const methodMap = blockMethodsOverride ?? creator?.api?.methods ?? {};
  const actions: ResolvedBlockAction[] = [];
  const methods: CallableBlockMethod[] = [];
  const actionMethodNames = new Set<string>();

  for (const [methodName, spec] of Object.entries(methodMap)) {
    const declaredActions = spec?.actions ?? [];
    if (declaredActions.length > 0) {
      actionMethodNames.add(methodName);
      for (const action of declaredActions) {
        if (!action?.name || !action.title) continue;
        actions.push({
          fullActionName: creatorName
            ? `${creatorName}.${action.name}`
            : action.name,
          method: methodName,
          action,
        });
      }
    }
  }

  for (const [methodName, spec] of Object.entries(methodMap)) {
    if (
      actionMethodNames.has(methodName) ||
      INTERNAL_BLOCK_METHODS.has(methodName)
    )
      continue;
    methods.push({
      name: methodName,
      description: spec?.description,
      inputSchema: spec?.input_schema,
    });
  }

  methods.sort((a, b) => a.name.localeCompare(b.name));
  return { actions, methods };
}

export type SchemaFieldKind =
  "string" | "boolean" | "number" | "integer" | "enum";

export type SimpleSchemaField = {
  name: string;
  kind: SchemaFieldKind;
  required: boolean;
  description?: string;
  defaultValue?: string | number | boolean;
  enumValues?: string[];
};

function resolveJsonSchemaType(
  prop: Record<string, unknown>,
): SchemaFieldKind | null {
  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    if (prop.enum.every((value) => typeof value === "string")) return "enum";
  }
  const rawType = prop.type;
  const primary = Array.isArray(rawType)
    ? rawType.find((item) => item !== "null")
    : rawType;
  if (
    primary === "string" ||
    primary === "boolean" ||
    primary === "number" ||
    primary === "integer"
  )
    return primary;
  return null;
}

export function extractSimpleSchemaFields(
  schema: Record<string, unknown> | undefined | null,
): SimpleSchemaField[] {
  if (!schema || typeof schema !== "object") return [];
  const props = schema.properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return [];
  const required = new Set<string>(
    Array.isArray(schema.required)
      ? schema.required.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
  );
  const fields: SimpleSchemaField[] = [];
  for (const [name, rawProp] of Object.entries(props)) {
    if (!rawProp || typeof rawProp !== "object" || Array.isArray(rawProp))
      continue;
    const prop = rawProp as Record<string, unknown>;
    const kind = resolveJsonSchemaType(prop);
    if (!kind) continue;
    const defaultValue =
      typeof prop.default === "string" ||
      typeof prop.default === "number" ||
      typeof prop.default === "boolean"
        ? prop.default
        : undefined;
    fields.push({
      name,
      kind,
      required: required.has(name),
      description:
        typeof prop.description === "string" ? prop.description : undefined,
      defaultValue,
      ...(kind === "enum" && {
        enumValues: prop.enum as string[],
      }),
    });
  }
  return fields;
}
