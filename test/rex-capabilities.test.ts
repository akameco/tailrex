import { describe, expect, test } from "bun:test";
import type { BlockInfo } from "../web/src/core/model";
import {
  EMPTY_BLOCK_CATALOG,
  FS_BROWSER_FLAVOR,
  FILE_VIEWER_FLAVOR,
  SHELL_FLAVOR,
  TERMINAL_CREATOR,
  blockDropTypes,
  blockHasMethod,
  blockPluginName,
  blockSupportsTerminalUi,
  collectBlockActions,
  creatableTerminalFlavors,
  createBlockCatalog,
  extractSimpleSchemaFields,
  hasExtendedBlocks,
  hostLabelForBlock,
  isRemoteBlock,
  shouldReflowBlock,
  supportsFsSelected,
  supportsFsUpload,
  supportsMultiHost,
  supportsOpenItems,
  supportsPluginRestart,
  supportsTerminalInput,
} from "../web/src/core/rex-capabilities";

const rex10Catalog = createBlockCatalog({
  creators: [
    {
      name: TERMINAL_CREATOR,
      title: "Terminal",
      description: "Runs a shell.",
      flavors: [
        {
          name: "shell",
          flavor: SHELL_FLAVOR,
          title: "Shell",
          description: "A terminal running your shell.",
        },
      ],
      api: {
        methods: {
          program_status: {},
          process: {},
          ports: {},
          title: {},
          clear: {
            actions: [{ name: "clear", title: "Clear Terminal" }],
          },
          resize: {},
          set_theme: {},
          download_begin: {},
          upload_begin: {},
          write: {},
        },
      },
    },
    {
      name: "com.superlogical.fs",
      title: "Files",
      description: "Copies files.",
      flavors: [
        {
          name: "fs",
          flavor: "com.superlogical.fs.fs",
          title: "Filesystem",
        },
      ],
      api: { methods: { download_begin: {}, upload_begin: {} } },
    },
  ],
});

const rex11Catalog = createBlockCatalog({
  generation: 7,
  creators: [
    {
      name: TERMINAL_CREATOR,
      title: "Terminal",
      flavors: [
        {
          name: "shell",
          flavor: SHELL_FLAVOR,
          title: "Shell",
          ui: ["terminal"],
          drop: ["file", "directory"],
        },
      ],
      api: {
        methods: {
          program_status: {},
          process: {},
          ports: {},
          title: {},
          clear: {
            actions: [{ name: "clear", title: "Clear Terminal" }],
          },
          input: {},
          drop: {},
          download_begin: {},
          upload_begin: {},
          resize: {},
          set_theme: {},
          write: {},
        },
      },
    },
    {
      name: "com.superlogical.fs",
      title: "Files",
      flavors: [
        {
          name: "browser",
          flavor: FS_BROWSER_FLAVOR,
          title: "File browser",
          ui: ["terminal"],
          drag: true,
          drop: ["file", "directory"],
          options_schema: {
            type: "object",
            properties: {
              working_dir: { type: "string", description: "Start folder" },
            },
          },
        },
        {
          name: "fs",
          flavor: "com.superlogical.fs.fs",
          title: "Filesystem",
        },
      ],
      api: {
        methods: {
          download_begin: {},
          upload_begin: {},
          selected: {},
          drag: {},
          drop: {},
          go_to: {
            description: "Jump to a directory",
            input_schema: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
            },
          },
          rename: {
            description: "Rename selected item",
            input_schema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          },
        },
      },
    },
    {
      name: "com.superlogical.viewer",
      title: "Viewer",
      flavors: [
        {
          name: "file",
          flavor: FILE_VIEWER_FLAVOR,
          title: "Viewer",
          ui: ["terminal"],
          drop: ["file", "directory", "text/plain"],
          open: [{ types: ["*/*"], rank: "fallback", many: true }],
          options_schema: {
            type: "object",
            properties: {
              path: { type: "string" },
            },
          },
        },
      ],
      api: { methods: { drop: {}, open: {} } },
    },
    {
      name: "com.example.notes",
      title: "Notes",
      plugin: "notes-plugin",
      availability: {
        state: "unavailable",
        reason: "plugin_crashed",
        message: "the plugin crashed",
      },
      flavors: [
        {
          name: "page",
          flavor: "com.example.notes.page",
          title: "Notes Page",
          ui: ["terminal"],
          options_schema: {
            type: "object",
            properties: {
              file: { type: "string", default: "todo.md" },
              readonly: { type: "boolean", default: false },
              mode: { type: "string", enum: ["view", "edit"] },
              zoom: { type: "integer", default: 1 },
            },
            required: ["file"],
          },
        },
      ],
      api: {
        methods: {
          sync: {
            description: "Sync notes",
            actions: [{ name: "sync", title: "Sync Now" }],
          },
          archive: { description: "Archive current note" },
        },
      },
    },
    {
      name: "com.superlogical.audio",
      title: "Audio",
      flavors: [
        {
          name: "microphone",
          flavor: "com.superlogical.audio.microphone",
          title: "Microphone",
        },
      ],
      api: { methods: { status: {} } },
    },
  ],
});

describe("rex-capabilities (Rex 1.0.x stable compatibility)", () => {
  const shellBlock: BlockInfo = {
    block_id: "block:1",
    creator_name: TERMINAL_CREATOR,
    flavor: SHELL_FLAVOR,
  };

  test("keeps all 1.1-only UI gates off on Rex 1.0.x rev 31", () => {
    expect(hasExtendedBlocks(rex10Catalog)).toBe(false);
    expect(hasExtendedBlocks(EMPTY_BLOCK_CATALOG)).toBe(false);
    expect(supportsOpenItems(31, rex10Catalog)).toBe(false);
    expect(supportsTerminalInput(shellBlock, rex10Catalog)).toBe(false);
    expect(supportsFsSelected(shellBlock, rex10Catalog)).toBe(false);
    expect(supportsFsUpload(shellBlock, rex10Catalog)).toBe(false);
    expect(supportsPluginRestart(31, [{ name: "notes" }])).toBe(false);
    expect(supportsMultiHost(31, [{ id: "host:1", label: "studio" }])).toBe(
      false,
    );
    expect(
      creatableTerminalFlavors(rex10Catalog).map((f) => f.flavor.flavor),
    ).toEqual([SHELL_FLAVOR]);
  });

  test("falls back to legacy terminal assumptions when catalog is empty", () => {
    expect(blockSupportsTerminalUi(shellBlock, EMPTY_BLOCK_CATALOG)).toBe(true);
    expect(
      blockHasMethod(shellBlock, "program_status", EMPTY_BLOCK_CATALOG),
    ).toBe(true);
    expect(blockHasMethod(shellBlock, "input", EMPTY_BLOCK_CATALOG)).toBe(
      false,
    );
    expect(
      blockSupportsTerminalUi(
        { creator_name: "com.superlogical.tunnel" },
        EMPTY_BLOCK_CATALOG,
      ),
    ).toBe(false);
    expect(shouldReflowBlock(true, shellBlock)).toBe(true);
  });
});

describe("rex-capabilities (Rex 1.1.0-preview)", () => {
  const fsBrowserBlock: BlockInfo = {
    block_id: "block:fs",
    creator_name: "com.superlogical.fs",
    flavor: FS_BROWSER_FLAVOR,
    ui: ["terminal"],
    drop: ["file", "directory"],
  };
  const viewerBlock: BlockInfo = {
    block_id: "block:view",
    creator_name: "com.superlogical.viewer",
    flavor: FILE_VIEWER_FLAVOR,
  };
  const audioBlock: BlockInfo = {
    block_id: "block:audio",
    creator_name: "com.superlogical.audio",
    flavor: "com.superlogical.audio.microphone",
  };
  const shellBlock: BlockInfo = {
    block_id: "block:shell",
    creator_name: TERMINAL_CREATOR,
    flavor: SHELL_FLAVOR,
    host_id: "local-host",
  };
  const remoteBlock: BlockInfo = {
    block_id: "block:remote",
    creator_name: TERMINAL_CREATOR,
    flavor: SHELL_FLAVOR,
    host_id: "remote-host",
    host: "host:studio",
  };

  test("detects terminal UI, non-TUI, methods, and reflow policy", () => {
    expect(hasExtendedBlocks(rex11Catalog)).toBe(true);
    expect(blockSupportsTerminalUi(fsBrowserBlock, rex11Catalog)).toBe(true);
    expect(blockSupportsTerminalUi(viewerBlock, rex11Catalog)).toBe(true);
    expect(blockSupportsTerminalUi(audioBlock, rex11Catalog)).toBe(false);

    expect(supportsOpenItems(64, rex11Catalog)).toBe(true);
    expect(supportsTerminalInput(shellBlock, rex11Catalog)).toBe(true);
    expect(supportsTerminalInput(fsBrowserBlock, rex11Catalog)).toBe(false);
    expect(supportsFsSelected(fsBrowserBlock, rex11Catalog)).toBe(true);
    expect(supportsFsUpload(fsBrowserBlock, rex11Catalog)).toBe(true);
    expect(blockHasMethod(fsBrowserBlock, "program_status", rex11Catalog)).toBe(
      false,
    );
    expect(blockHasMethod(fsBrowserBlock, "go_to", rex11Catalog)).toBe(true);
    expect(blockDropTypes(viewerBlock, rex11Catalog)).toEqual([
      "file",
      "directory",
      "text/plain",
    ]);
    expect(shouldReflowBlock(true, shellBlock)).toBe(true);
    expect(shouldReflowBlock(true, fsBrowserBlock)).toBe(false);
    expect(shouldReflowBlock(true, viewerBlock)).toBe(false);
  });

  test("orders creatable flavors with Shell, File browser, Viewer first", () => {
    expect(
      creatableTerminalFlavors(rex11Catalog).map(
        (entry) => entry.flavor.flavor,
      ),
    ).toEqual([
      SHELL_FLAVOR,
      FS_BROWSER_FLAVOR,
      FILE_VIEWER_FLAVOR,
      "com.example.notes.page",
    ]);
  });

  test("detects remote blocks, plugin ownership, and gates", () => {
    const hosts = [
      { id: "host:studio", label: "studio", host_id: "remote-host" },
    ];
    expect(supportsMultiHost(64, hosts)).toBe(true);
    expect(supportsPluginRestart(64, [{ name: "notes-plugin" }])).toBe(true);
    expect(isRemoteBlock(shellBlock, "local-host")).toBe(false);
    expect(isRemoteBlock(remoteBlock, "local-host")).toBe(true);
    expect(hostLabelForBlock(remoteBlock, hosts, "local-host")).toBe("studio");
    expect(hostLabelForBlock({ host_id: "unknown" }, hosts, "local-host")).toBe(
      "remote",
    );
    expect(
      blockPluginName({ creator_name: "com.example.notes" }, rex11Catalog),
    ).toBe("notes-plugin");
  });

  test("collects declared actions and callable non-internal methods", () => {
    const fsActions = collectBlockActions(fsBrowserBlock, rex11Catalog);
    expect(fsActions.actions).toEqual([]);
    expect(fsActions.methods.map((m) => m.name)).toEqual(["go_to", "rename"]);

    const notesActions = collectBlockActions(
      { creator_name: "com.example.notes" },
      rex11Catalog,
    );
    expect(notesActions.actions.map((a) => a.fullActionName)).toEqual([
      "com.example.notes.sync",
    ]);
    expect(notesActions.methods.map((m) => m.name)).toEqual(["archive"]);
  });

  test("extracts simple JSON Schema fields for mobile forms", () => {
    const notesFlavor = rex11Catalog.flavors.get("com.example.notes.page")!;
    const fields = extractSimpleSchemaFields(notesFlavor.flavor.options_schema);
    expect(fields).toEqual([
      {
        name: "file",
        kind: "string",
        required: true,
        description: undefined,
        defaultValue: "todo.md",
      },
      {
        name: "readonly",
        kind: "boolean",
        required: false,
        description: undefined,
        defaultValue: false,
      },
      {
        name: "mode",
        kind: "enum",
        required: false,
        description: undefined,
        defaultValue: undefined,
        enumValues: ["view", "edit"],
      },
      {
        name: "zoom",
        kind: "integer",
        required: false,
        description: undefined,
        defaultValue: 1,
      },
    ]);
  });
});
