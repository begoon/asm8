// Playground workspace storage: the files that are open (tabs), the active
// tab and the main (entry) file, saved either as "Without project" or as a
// named project.
//
// "Without project" is the storage format that predates projects and that
// existing users already have in their browsers. It must keep working
// unchanged, so it lives under the same keys and in the same format:
//
//   asm8-playground:tabs     JSON array of tabs
//   asm8-playground:active   index of the active tab
//   asm8-playground:main     index of the main tab, "" for "active tab"
//
// Projects use only new keys, which older playground builds never read:
//
//   asm8-playground:projects          JSON array of { id, name, created }
//   asm8-playground:project:<id>      JSON { tabs, active, main }
//   asm8-playground:current-project   id of the open project, "" for none
//
// Nothing here renames, migrates or deletes the "Without project" keys.

export interface StoredTab {
  filename: string;
  source: string;
  selectionStart?: number;
  selectionEnd?: number;
  scrollTop?: number;
  scrollLeft?: number;
}

export interface Workspace {
  tabs: StoredTab[];
  active: number;
  main: number | null;
}

export interface ProjectMeta {
  id: string;
  name: string;
  created: number;
}

export type KeyValueStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export const LEGACY_TABS_KEY = "asm8-playground:tabs";
export const LEGACY_ACTIVE_KEY = "asm8-playground:active";
export const LEGACY_MAIN_KEY = "asm8-playground:main";
export const PROJECTS_KEY = "asm8-playground:projects";
export const CURRENT_PROJECT_KEY = "asm8-playground:current-project";
export const PROJECT_KEY_PREFIX = "asm8-playground:project:";

export const NO_PROJECT_NAME = "Without project";
export const PROJECT_FILE_FORMAT = "asm8-project";
export const PROJECT_FILE_VERSION = 1;
const MAX_NAME_LENGTH = 100;

export const projectKey = (id: string): string => PROJECT_KEY_PREFIX + id;

function numOrUndef(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function parseTabs(raw: unknown, defaultFilename: string): StoredTab[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.map((t) => ({
    filename: String(t?.filename ?? defaultFilename),
    source: String(t?.source ?? ""),
    selectionStart: numOrUndef(t?.selectionStart),
    selectionEnd: numOrUndef(t?.selectionEnd),
    scrollTop: numOrUndef(t?.scrollTop),
    scrollLeft: numOrUndef(t?.scrollLeft),
  }));
}

function parseIndex(v: unknown, length: number): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < length ? n : null;
}

function readJson(storage: KeyValueStorage, key: string): unknown {
  try {
    const raw = storage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

// --- Without project (the original format) ---------------------------------

// Reads the original keys exactly as the playground did before projects.
// Returns null when there are no saved tabs, so the caller can fall back to
// the even older single-file keys or to the first example.
export function loadLegacyWorkspace(
  storage: KeyValueStorage,
  defaultFilename: string,
): Workspace | null {
  const tabs = parseTabs(readJson(storage, LEGACY_TABS_KEY), defaultFilename);
  if (!tabs) return null;
  let a = 0;
  let savedMain: string | null = null;
  try {
    a = Number(storage.getItem(LEGACY_ACTIVE_KEY) ?? 0) | 0;
    savedMain = storage.getItem(LEGACY_MAIN_KEY);
  } catch {}
  return {
    tabs,
    active: a < 0 || a >= tabs.length ? 0 : a,
    main: parseIndex(savedMain, tabs.length),
  };
}

function saveLegacyWorkspace(storage: KeyValueStorage, ws: Workspace) {
  storage.setItem(LEGACY_TABS_KEY, JSON.stringify(ws.tabs));
  storage.setItem(LEGACY_ACTIVE_KEY, String(ws.active));
  storage.setItem(LEGACY_MAIN_KEY, ws.main === null ? "" : String(ws.main));
}

// --- Projects ----------------------------------------------------------------

export function listProjects(storage: KeyValueStorage): ProjectMeta[] {
  const raw = readJson(storage, PROJECTS_KEY);
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ProjectMeta[] = [];
  for (const p of raw) {
    if (!p || typeof p.id !== "string" || !p.id || seen.has(p.id)) continue;
    if (typeof p.name !== "string" || !p.name.trim()) continue;
    seen.add(p.id);
    out.push({
      id: p.id,
      name: p.name,
      created: typeof p.created === "number" ? p.created : 0,
    });
  }
  return out;
}

export function sortProjects(list: ProjectMeta[]): ProjectMeta[] {
  return [...list].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, {
      numeric: true,
      sensitivity: "base",
    }),
  );
}

function writeProjects(storage: KeyValueStorage, list: ProjectMeta[]) {
  storage.setItem(PROJECTS_KEY, JSON.stringify(list));
}

export function loadProjectWorkspace(
  storage: KeyValueStorage,
  id: string,
  defaultFilename: string,
): Workspace | null {
  const raw = readJson(storage, projectKey(id)) as {
    tabs?: unknown;
    active?: unknown;
    main?: unknown;
  } | null;
  if (!raw || typeof raw !== "object") return null;
  const tabs = parseTabs(raw.tabs, defaultFilename);
  if (!tabs) return null;
  return {
    tabs,
    active: parseIndex(raw.active, tabs.length) ?? 0,
    main: parseIndex(raw.main, tabs.length),
  };
}

// The open project, or null for "Without project". An id that no longer
// names a readable project counts as "Without project".
export function currentProjectId(storage: KeyValueStorage): string | null {
  let id: string | null = null;
  try {
    id = storage.getItem(CURRENT_PROJECT_KEY);
  } catch {}
  if (!id) return null;
  return listProjects(storage).some((p) => p.id === id) ? id : null;
}

export function setCurrentProjectId(
  storage: KeyValueStorage,
  id: string | null,
) {
  storage.setItem(CURRENT_PROJECT_KEY, id ?? "");
}

// Saves the workspace of a project, or of "Without project" when id is
// null. Throws when the browser refuses to store it (quota, privacy mode).
export function saveWorkspace(
  storage: KeyValueStorage,
  id: string | null,
  ws: Workspace,
) {
  if (id === null) {
    saveLegacyWorkspace(storage, ws);
    return;
  }
  storage.setItem(
    projectKey(id),
    JSON.stringify({ tabs: ws.tabs, active: ws.active, main: ws.main }),
  );
}

export function newProjectId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Returns an error message, or null when the name can be used.
export function validateProjectName(
  list: ProjectMeta[],
  name: string,
  exceptId: string | null = null,
): string | null {
  const n = name.trim();
  if (!n) return "The project name cannot be empty.";
  if (n.length > MAX_NAME_LENGTH)
    return `The project name is longer than ${MAX_NAME_LENGTH} characters.`;
  const lower = n.toLocaleLowerCase();
  if (lower === NO_PROJECT_NAME.toLocaleLowerCase())
    return `"${NO_PROJECT_NAME}" is reserved.`;
  if (
    list.some((p) => p.id !== exceptId && p.name.toLocaleLowerCase() === lower)
  )
    return `A project named "${n}" already exists.`;
  return null;
}

// "Project 1", "Project 2", ... — the first one not taken.
export function nextProjectName(list: ProjectMeta[]): string {
  let n = 1;
  while (validateProjectName(list, `Project ${n}`) !== null) n++;
  return `Project ${n}`;
}

// The name itself if free, otherwise "name (2)", "name (3)", ...
export function uniqueProjectName(list: ProjectMeta[], name: string): string {
  const base = name.trim().slice(0, MAX_NAME_LENGTH - 8);
  if (!base || base.toLocaleLowerCase() === NO_PROJECT_NAME.toLocaleLowerCase())
    return nextProjectName(list);
  if (validateProjectName(list, base) === null) return base;
  let n = 2;
  while (validateProjectName(list, `${base} (${n})`) !== null) n++;
  return `${base} (${n})`;
}

export function createProject(
  storage: KeyValueStorage,
  name: string,
  ws: Workspace,
): ProjectMeta {
  const list = listProjects(storage);
  const err = validateProjectName(list, name);
  if (err) throw new Error(err);
  const meta: ProjectMeta = {
    id: newProjectId(),
    name: name.trim(),
    created: Date.now(),
  };
  // Write the files first: a project in the list without files would be
  // skipped on load, while files without a list entry are just unused.
  saveWorkspace(storage, meta.id, ws);
  try {
    writeProjects(storage, [...list, meta]);
  } catch (e) {
    try {
      storage.removeItem(projectKey(meta.id));
    } catch {}
    throw e;
  }
  return meta;
}

export function renameProject(
  storage: KeyValueStorage,
  id: string,
  name: string,
) {
  const list = listProjects(storage);
  const err = validateProjectName(list, name, id);
  if (err) throw new Error(err);
  writeProjects(
    storage,
    list.map((p) => (p.id === id ? { ...p, name: name.trim() } : p)),
  );
}

export function deleteProject(storage: KeyValueStorage, id: string) {
  writeProjects(
    storage,
    listProjects(storage).filter((p) => p.id !== id),
  );
  storage.removeItem(projectKey(id));
  try {
    if (storage.getItem(CURRENT_PROJECT_KEY) === id)
      storage.setItem(CURRENT_PROJECT_KEY, "");
  } catch {}
}

// --- Project files (export / import) ----------------------------------------

export interface ProjectFile {
  format: typeof PROJECT_FILE_FORMAT;
  version: number;
  name: string;
  main: string | null;
  active: string;
  files: { filename: string; source: string }[];
}

export function exportProject(name: string, ws: Workspace): ProjectFile {
  return {
    format: PROJECT_FILE_FORMAT,
    version: PROJECT_FILE_VERSION,
    name,
    main: ws.main === null ? null : ws.tabs[ws.main].filename,
    active: ws.tabs[ws.active].filename,
    files: ws.tabs.map((t) => ({ filename: t.filename, source: t.source })),
  };
}

// Parses and checks a project file. Throws an Error with a readable
// message when the file is not a valid project.
export function parseProjectFile(text: string): {
  name: string;
  workspace: Workspace;
} {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The file is not valid JSON.");
  }
  if (!data || typeof data !== "object" || data.format !== PROJECT_FILE_FORMAT)
    throw new Error("The file is not an asm8 project.");
  if (typeof data.version !== "number" || data.version > PROJECT_FILE_VERSION)
    throw new Error(
      `Unsupported project file version: ${String(data.version)}.`,
    );
  if (!Array.isArray(data.files) || data.files.length === 0)
    throw new Error("The project has no files.");
  const names = new Set<string>();
  const tabs: StoredTab[] = data.files.map((f: any, i: number) => {
    if (!f || typeof f.filename !== "string" || !f.filename.trim())
      throw new Error(`File #${i + 1} has no name.`);
    if (typeof f.source !== "string")
      throw new Error(`File "${f.filename}" has no source text.`);
    const filename = f.filename.trim();
    if (names.has(filename))
      throw new Error(`The file "${filename}" appears twice.`);
    names.add(filename);
    return { filename, source: f.source };
  });
  const indexOf = (v: unknown): number | null => {
    if (typeof v !== "string") return null;
    const i = tabs.findIndex((t) => t.filename === v.trim());
    return i === -1 ? null : i;
  };
  return {
    name: typeof data.name === "string" ? data.name.trim() : "",
    workspace: {
      tabs,
      active: indexOf(data.active) ?? 0,
      main: indexOf(data.main),
    },
  };
}
