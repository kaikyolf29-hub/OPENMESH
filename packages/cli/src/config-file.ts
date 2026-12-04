import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CONFIG_FILE_NAMES,
  canonicalVirtualModelId,
  configSchema,
  LEGACY_VIRTUAL_MODEL_IDS,
  migrateLegacyConfig,
  VIRTUAL_MODEL_IDS,
} from "@openmesh/core";
import { isMap, isNode, isScalar, parseDocument, visit } from "yaml";
import { CliError, hasErrorCode } from "./errors.js";

const reserved = new Set(["__proto__", "prototype", "constructor"]);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsePath(key: string): string[] {
  const invalid = () => new CliError("cli.error.invalidKey", { key });
  // Accept the official virtual ID as written (legacy IDs contain a dot) in addition to a quoted bracket key.
  const written = [...VIRTUAL_MODEL_IDS, ...Object.keys(LEGACY_VIRTUAL_MODEL_IDS)].find(
    (id) => key === `profiles.${id}` || key.startsWith(`profiles.${id}.`),
  );
  const path = written
    ? `profiles[${JSON.stringify(written)}]${key.slice("profiles.".length + written.length)}`
    : key;
  const parts: string[] = [];
  let offset = 0;
  for (const token of path.matchAll(/(?:^|\.)([\w$-]+)|\[("(?:[^"\\]|\\.)*")\]/g)) {
    if (token.index !== offset) throw invalid();
    let part: string;
    try {
      part = token[1] ?? JSON.parse(token[2] ?? '""');
    } catch {
      throw invalid();
    }
    if (!part || reserved.has(part)) throw invalid();
    parts.push(part);
    offset += token[0].length;
  }
  if (parts.length === 0 || offset !== path.length) throw invalid();
  // Profiles saved under a legacy id are loaded under the current one, whatever spelling the key used.
  const profile = parts[0] === "profiles" && parts[1] ? canonicalVirtualModelId(parts[1]) : undefined;
  if (profile) parts[1] = profile;
  return parts;
}

function arrayIndex(container: unknown[], segment: string): number | undefined {
  if (!/^(0|[1-9]\d*)$/.test(segment)) return;
  const index = Number(segment);
  if (index <= container.length) return index;
}

function getChild(container: unknown, segment: string): unknown {
  if (Array.isArray(container)) {
    const index = arrayIndex(container, segment);
    return index === undefined ? undefined : container[index];
  }
  if (isObject(container) && Object.hasOwn(container, segment)) return container[segment];
}

export function getConfigValue(config: unknown, path: string): unknown {
  const value = parsePath(path).reduce<unknown>((root, segment) => getChild(root, segment), config);
  if (value === undefined) throw new CliError("cli.error.invalidKey", { key: path });
  return value;
}

function setChild(container: unknown, segment: string, value: unknown, path: string): string | number {
  if (Array.isArray(container)) {
    const index = arrayIndex(container, segment);
    if (index !== undefined) {
      container[index] = value;
      return index;
    }
  } else if (isObject(container)) {
    container[segment] = value;
    return segment;
  }
  throw new CliError("cli.error.invalidKey", { key: path });
}

function updateValue(config: unknown, path: string, value: unknown): Array<string | number> {
  const parts = parsePath(path);
  const yamlPath: Array<string | number> = [];
  let node = config;
  for (const [index, segment] of parts.entries()) {
    const last = index === parts.length - 1;
    const prior = getChild(node, segment);
    const next = last ? value : (prior ?? (/^\d+$/.test(parts[index + 1] ?? "") ? [] : {}));
    yamlPath.push(setChild(node, segment, next, path));
    node = next;
  }
  return yamlPath;
}

async function configSource(directory: string): Promise<{ path: string; source: string }> {
  for (const filename of CONFIG_FILE_NAMES) {
    const path = join(directory, filename);
    try {
      return { path, source: (await readFile(path, "utf8")).replace(/^\uFEFF/, "") };
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
  }
  return { path: join(directory, CONFIG_FILE_NAMES[0]), source: "{}" };
}

export function parseConfigValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Renames legacy virtual model ids inside a YAML document, keeping its comments and layout. */
function migrateYamlDocument(yaml: ReturnType<typeof parseDocument>): void {
  const profiles = yaml.get("profiles", true);
  if (isMap(profiles)) {
    // Newer old ids first, so they win over older ones as in migrateLegacyConfig.
    const legacyOrder = Object.keys(LEGACY_VIRTUAL_MODEL_IDS);
    const order = (key: unknown) => {
      const value = isScalar(key) ? key.value : key;
      const index = typeof value === "string" ? legacyOrder.indexOf(value) : -1;
      return index < 0 ? legacyOrder.length : index;
    };
    for (const pair of [...profiles.items].sort((a, b) => order(a.key) - order(b.key))) {
      const legacy = isScalar(pair.key) ? pair.key.value : pair.key;
      if (typeof legacy !== "string" || !Object.hasOwn(LEGACY_VIRTUAL_MODEL_IDS, legacy)) continue;
      const id = LEGACY_VIRTUAL_MODEL_IDS[legacy];
      if (!id) continue;
      if (profiles.has(id)) {
        // The current id wins, as in migrateLegacyConfig. Keep a legacy entry that defines an anchor,
        // because another entry may still point to it.
        if (!definesAnchor(pair.value)) profiles.delete(legacy);
        continue;
      }
      // Rename in place: moving the node to the end could put an alias before its anchor.
      if (isScalar(pair.key)) pair.key.value = id;
      else pair.key = id;
    }
  }
  const aliases = yaml.getIn(["server", "modelAliases"]);
  if (aliases && typeof aliases === "object" && "items" in aliases) {
    const migrated = migrateLegacyConfig({ server: { modelAliases: yaml.toJS()?.server?.modelAliases } }) as {
      server: { modelAliases: Record<string, unknown> };
    };
    for (const [pattern, target] of Object.entries(migrated.server.modelAliases)) {
      if (yaml.getIn(["server", "modelAliases", pattern]) !== target) {
        yaml.setIn(["server", "modelAliases", pattern], target);
      }
    }
  }
}

function definesAnchor(node: unknown): boolean {
  let found = false;
  if (isNode(node)) {
    visit(node, {
      Node(_, child) {
        if (child.anchor) {
          found = true;
          return visit.BREAK;
        }
      },
    });
  }
  return found;
}

export async function setConfigValue(directory: string, key: string, value: unknown): Promise<void> {
  const { path, source } = await configSource(directory);
  const yaml = path.endsWith(".json") ? undefined : parseDocument(source);
  let data: unknown;
  try {
    if (yaml?.errors.length) throw new Error();
    data = migrateLegacyConfig((yaml ? yaml.toJS() : JSON.parse(source)) ?? {});
  } catch {
    throw new CliError("cli.error.configInvalid");
  }
  const segments = updateValue(data, key, value);
  // The new value can name a legacy id too (an alias target or a whole profiles map): store the current id.
  data = migrateLegacyConfig(data);
  const written = segments.reduce<unknown>((node, segment) => getChild(node, String(segment)), data);
  const checked = configSchema.safeParse(data);
  if (!checked.success) {
    const issues = checked.error.issues.map((issue) => issue.path.join(".")).filter(Boolean);
    throw new CliError("cli.error.configInvalidField", { path: issues.join(", ") || key });
  }
  getConfigValue(checked.data, key);
  // YAML's document API keeps neighboring comments. JSON keeps the original values and shape.
  if (yaml) {
    migrateYamlDocument(yaml);
    yaml.setIn(segments, written);
  }
  const content = yaml ? String(yaml) : `${JSON.stringify(data, null, 2)}\n`;
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, content, { flag: "wx", mode: 0o600 });
  try {
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}
