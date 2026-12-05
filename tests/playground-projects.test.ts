import { describe, expect, test } from "bun:test";
import {
  createProject,
  CURRENT_PROJECT_KEY,
  currentProjectId,
  deleteProject,
  exportProject,
  LEGACY_ACTIVE_KEY,
  LEGACY_MAIN_KEY,
  LEGACY_TABS_KEY,
  listProjects,
  loadLegacyWorkspace,
  loadProjectWorkspace,
  nextProjectName,
  parseProjectFile,
  PROJECTS_KEY,
  projectKey,
  renameProject,
  saveWorkspace,
  setCurrentProjectId,
  sortProjects,
  uniqueProjectName,
  validateProjectName,
  type Workspace,
} from "../docs/projects";

class MemoryStorage {
  map = new Map<string, string>();
  quota = Infinity;
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    if (v.length > this.quota) throw new Error("QuotaExceededError");
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  snapshot(prefix = "") {
    return Object.fromEntries(
      [...this.map].filter(([k]) => k.startsWith(prefix)),
    );
  }
}

const DEFAULT = "program.asm";

// Storage exactly as a pre-projects playground left it.
function legacyStorage(): MemoryStorage {
  const s = new MemoryStorage();
  s.setItem(
    LEGACY_TABS_KEY,
    JSON.stringify([
      {
        filename: "main.asm",
        source: 'include "defs.inc"\nhlt',
        scrollTop: 40,
      },
      { filename: "defs.inc", source: "X equ 1", selectionStart: 3 },
    ]),
  );
  s.setItem(LEGACY_ACTIVE_KEY, "1");
  s.setItem(LEGACY_MAIN_KEY, "0");
  s.setItem("asm8-playground:theme", "dark");
  return s;
}

const legacyKeys = (s: MemoryStorage) => ({
  tabs: s.getItem(LEGACY_TABS_KEY),
  active: s.getItem(LEGACY_ACTIVE_KEY),
  main: s.getItem(LEGACY_MAIN_KEY),
});

const ws = (...files: string[]): Workspace => ({
  tabs: files.map((f) => ({ filename: f, source: `; ${f}` })),
  active: 0,
  main: null,
});

describe("Without project (pre-projects storage)", () => {
  test("loads the original keys unchanged", () => {
    const s = legacyStorage();
    expect(currentProjectId(s)).toBeNull();
    expect(loadLegacyWorkspace(s, DEFAULT)).toEqual({
      tabs: [
        {
          filename: "main.asm",
          source: 'include "defs.inc"\nhlt',
          scrollTop: 40,
        } as any,
        { filename: "defs.inc", source: "X equ 1", selectionStart: 3 },
      ].map((t) => ({
        selectionStart: undefined,
        selectionEnd: undefined,
        scrollTop: undefined,
        scrollLeft: undefined,
        ...t,
      })),
      active: 1,
      main: 0,
    });
  });

  test("an empty main means active-tab mode, bad indexes are ignored", () => {
    const s = legacyStorage();
    s.setItem(LEGACY_MAIN_KEY, "");
    s.setItem(LEGACY_ACTIVE_KEY, "9");
    const w = loadLegacyWorkspace(s, DEFAULT)!;
    expect(w.main).toBeNull();
    expect(w.active).toBe(0);
  });

  test("returns null when only the older single-file keys exist", () => {
    const s = new MemoryStorage();
    s.setItem("asm8-playground:source", "hlt");
    s.setItem("asm8-playground:filename", "old.asm");
    expect(loadLegacyWorkspace(s, DEFAULT)).toBeNull();
    expect(currentProjectId(s)).toBeNull();
  });

  test("saving writes the original keys in the original format", () => {
    const s = new MemoryStorage();
    const w = ws("a.asm", "b.asm");
    w.active = 1;
    saveWorkspace(s, null, w);
    expect(JSON.parse(s.getItem(LEGACY_TABS_KEY)!)).toEqual(w.tabs);
    expect(s.getItem(LEGACY_ACTIVE_KEY)).toBe("1");
    expect(s.getItem(LEGACY_MAIN_KEY)).toBe("");
    expect(s.getItem(PROJECTS_KEY)).toBeNull();
  });

  test("project operations never touch the original keys", () => {
    const s = legacyStorage();
    const before = legacyKeys(s);
    const p1 = createProject(s, "Project 1", ws("p1.asm"));
    const p2 = createProject(s, "Project 2", ws("p2.asm"));
    setCurrentProjectId(s, p1.id);
    saveWorkspace(s, p1.id, ws("edited.asm"));
    renameProject(s, p1.id, "Renamed");
    deleteProject(s, p1.id);
    deleteProject(s, p2.id);
    setCurrentProjectId(s, null);
    expect(legacyKeys(s)).toEqual(before);
    expect(s.getItem("asm8-playground:theme")).toBe("dark");
  });
});

describe("projects", () => {
  test("create, list, load and save", () => {
    const s = new MemoryStorage();
    const p = createProject(s, "  Project 1 ", ws("a.asm"));
    expect(p.name).toBe("Project 1");
    expect(listProjects(s).map((x) => x.name)).toEqual(["Project 1"]);
    const w = ws("a.asm", "b.inc");
    w.active = 1;
    w.main = 0;
    saveWorkspace(s, p.id, w);
    expect(loadProjectWorkspace(s, p.id, DEFAULT)).toMatchObject(w);
  });

  test("current project falls back to none when it is unknown", () => {
    const s = new MemoryStorage();
    s.setItem(CURRENT_PROJECT_KEY, "missing");
    expect(currentProjectId(s)).toBeNull();
    const p = createProject(s, "P", ws("a.asm"));
    setCurrentProjectId(s, p.id);
    expect(currentProjectId(s)).toBe(p.id);
  });

  test("a corrupt project list counts as no projects", () => {
    const s = legacyStorage();
    s.setItem(PROJECTS_KEY, "{not json");
    s.setItem(CURRENT_PROJECT_KEY, "x");
    expect(listProjects(s)).toEqual([]);
    expect(currentProjectId(s)).toBeNull();
    expect(loadLegacyWorkspace(s, DEFAULT)?.tabs.length).toBe(2);
  });

  test("a corrupt project file loads as null", () => {
    const s = new MemoryStorage();
    const p = createProject(s, "P", ws("a.asm"));
    s.setItem(projectKey(p.id), "[]");
    expect(loadProjectWorkspace(s, p.id, DEFAULT)).toBeNull();
  });

  test("names: required, unique ignoring case, reserved", () => {
    const s = new MemoryStorage();
    createProject(s, "Project 1", ws("a.asm"));
    const list = listProjects(s);
    expect(validateProjectName(list, " ")).not.toBeNull();
    expect(validateProjectName(list, "project 1")).not.toBeNull();
    expect(validateProjectName(list, "without PROJECT")).not.toBeNull();
    expect(validateProjectName(list, "Project 1", list[0].id)).toBeNull();
    expect(() => createProject(s, "PROJECT 1", ws("b.asm"))).toThrow();
    expect(nextProjectName(list)).toBe("Project 2");
    expect(uniqueProjectName(list, "Project 1")).toBe("Project 1 (2)");
    expect(uniqueProjectName(list, "Without project")).toBe("Project 2");
  });

  test("sorts names naturally", () => {
    const list = ["Project 10", "project 2", "Alpha"].map((name, i) => ({
      id: String(i),
      name,
      created: 0,
    }));
    expect(sortProjects(list).map((p) => p.name)).toEqual([
      "Alpha",
      "project 2",
      "Project 10",
    ]);
  });

  test("rename and delete", () => {
    const s = new MemoryStorage();
    const p = createProject(s, "A", ws("a.asm"));
    const q = createProject(s, "B", ws("b.asm"));
    expect(() => renameProject(s, p.id, "b")).toThrow();
    renameProject(s, p.id, "C");
    setCurrentProjectId(s, p.id);
    deleteProject(s, p.id);
    expect(listProjects(s).map((x) => x.id)).toEqual([q.id]);
    expect(s.getItem(projectKey(p.id))).toBeNull();
    expect(currentProjectId(s)).toBeNull();
  });

  test("a failed create leaves no half-made project", () => {
    const s = new MemoryStorage();
    s.quota = 50;
    expect(() => createProject(s, "Big", ws("x".repeat(100)))).toThrow();
    expect(s.snapshot("asm8-playground:")).toEqual({});
  });
});

describe("project files", () => {
  test("export then import gives back the same files", () => {
    const w = ws("main.asm", "defs.inc");
    w.active = 1;
    w.main = 0;
    const text = JSON.stringify(exportProject("Game", w));
    const { name, workspace } = parseProjectFile(text);
    expect(name).toBe("Game");
    expect(workspace).toEqual(w);
  });

  test("main and active are stored as filenames", () => {
    const w = ws("a.asm", "b.asm");
    w.main = 1;
    const f = exportProject("P", w);
    expect(f).toMatchObject({
      format: "asm8-project",
      version: 1,
      main: "b.asm",
      active: "a.asm",
    });
  });

  test("rejects invalid files", () => {
    const bad = [
      "nope",
      "{}",
      JSON.stringify({ format: "asm8-project", version: 99, files: [] }),
      JSON.stringify({ format: "asm8-project", version: 1, files: [] }),
      JSON.stringify({
        format: "asm8-project",
        version: 1,
        files: [{ filename: "", source: "" }],
      }),
      JSON.stringify({
        format: "asm8-project",
        version: 1,
        files: [
          { filename: "a.asm", source: "" },
          { filename: "a.asm", source: "" },
        ],
      }),
    ];
    for (const t of bad) expect(() => parseProjectFile(t)).toThrow();
  });

  test("unknown main or active filenames fall back to defaults", () => {
    const { workspace } = parseProjectFile(
      JSON.stringify({
        format: "asm8-project",
        version: 1,
        main: "gone.asm",
        active: "gone.asm",
        files: [{ filename: "a.asm", source: "hlt" }],
      }),
    );
    expect(workspace.main).toBeNull();
    expect(workspace.active).toBe(0);
  });
});
