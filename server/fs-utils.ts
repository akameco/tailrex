import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { chmod, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const OWNER_ONLY_DIR = 0o700;
export const OWNER_READ_WRITE = 0o600;

export type BuildInfo = {
  version: string;
  commit: string;
  builtAt?: string;
};

export async function writeOwnerOnlyFile(
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const tmpPath = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(tmpPath, content, { mode: OWNER_READ_WRITE });
  await chmod(tmpPath, OWNER_READ_WRITE);
  await rename(tmpPath, path);
}

export function writeOwnerOnlyFileSync(
  path: string,
  content: string | Uint8Array,
): void {
  const tmpPath = `${path}.${crypto.randomUUID()}.tmp`;
  writeFileSync(tmpPath, content, { mode: OWNER_READ_WRITE });
  chmodSync(tmpPath, OWNER_READ_WRITE);
  renameSync(tmpPath, path);
}

const XML_ENTITY_MAP: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
  "&amp;": "&",
};
const XML_ENTITY_RE = /&(?:lt|gt|quot|apos|amp);/g;

export function decodeXmlEntities(text: string): string {
  return text.replace(
    XML_ENTITY_RE,
    (entity) => XML_ENTITY_MAP[entity] ?? entity,
  );
}

export function readBuildInfo(
  baseDir: string,
  options: { fallbackToPackage?: boolean } = {},
): BuildInfo {
  const buildInfoPath = join(baseDir, "build-info.json");
  if (existsSync(buildInfoPath)) {
    try {
      const parsed = JSON.parse(
        readFileSync(buildInfoPath, "utf8"),
      ) as Partial<BuildInfo>;
      return {
        version:
          typeof parsed.version === "string" && parsed.version
            ? parsed.version
            : "0.1.0",
        commit:
          typeof parsed.commit === "string" && parsed.commit
            ? parsed.commit
            : "unknown",
        ...(typeof parsed.builtAt === "string"
          ? { builtAt: parsed.builtAt }
          : {}),
      };
    } catch {
      // Fall through to fallback below.
    }
  }
  if (options.fallbackToPackage) {
    const pkgPath = join(baseDir, "..", "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          version?: string;
        };
        return {
          version:
            typeof pkg.version === "string" && pkg.version
              ? pkg.version
              : "0.1.0",
          commit: "dev",
        };
      } catch {
        // Fall through to default below.
      }
    }
  }
  return { version: "0.1.0", commit: "dev" };
}
