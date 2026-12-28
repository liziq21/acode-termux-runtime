import type { ProjectFolder } from "./projectDiscovery";

export type ProjectKind = "flutter" | "dart" | "bazel" | "fuchsia" | "dart-sdk" | "unknown";
export type ClassifiedProject = ProjectFolder & {
  name: string | null;
  kind: ProjectKind;
  dartConstraint: string | null;
  flutterConstraint: string | null;
  resolution: string | null;
  workspaceMembers: string[];
  dependencyCount: number;
  devDependencyCount: number;
  isWorkspaceRoot: boolean;
};

function yamlSection(text: string, name: string): string {
  const match = new RegExp(`(?:^|\\n)${name}:\\s*\\n([\\s\\S]*?)(?=\\n[A-Za-z_][\\w-]*:|$)`, "m").exec(text);
  return match?.[1] ?? "";
}

function scalar(text: string, key: string): string | null {
  const match = new RegExp(`^${key}:\\s*([^\\n#]+)`, "m").exec(text);
  return match?.[1]?.trim().replace(/^['"]|['"]$/g, "") ?? null;
}

function countEntries(block: string): number {
  return block.split("\n").filter(line => /^ {2}[A-Za-z0-9_][A-Za-z0-9_-]*:\s*/.test(line)).length;
}

function referencesFlutter(pubspec: string): boolean {
  if (!pubspec.includes("flutter") && !pubspec.includes("sky_engine")) return false;
  const dependencies = yamlSection(pubspec, "dependencies");
  const devDependencies = yamlSection(pubspec, "dev_dependencies");
  return /^(?: {2})(?:flutter|flutter_test|flutter_goldens|sky_engine):/m.test(dependencies + "\n" + devDependencies);
}

export function classifyProject(project: ProjectFolder): ClassifiedProject {
  const text = project.pubspec ?? "";
  const dependencies = yamlSection(text, "dependencies");
  const devDependencies = yamlSection(text, "dev_dependencies");
  const environment = yamlSection(text, "environment");
  const workspace = yamlSection(text, "workspace");
  const members = [...workspace.matchAll(/^ {2}-\s*(.+?)\s*$/gm)].map(match => match[1]);
  const isFlutter = referencesFlutter(text) || project.hasFlutterCreate || project.hasFlutterSdkMarkers;
  return {
    ...project,
    name: scalar(text, "name"),
    kind: isFlutter ? "flutter" : text ? "dart" : "unknown",
    dartConstraint: scalar(environment, "sdk"),
    flutterConstraint: scalar(environment, "flutter"),
    resolution: scalar(text, "resolution"),
    workspaceMembers: members,
    dependencyCount: countEntries(dependencies),
    devDependencyCount: countEntries(devDependencies),
    isWorkspaceRoot: members.length > 0,
  };
}

export function classifyWorkspace(projects: ClassifiedProject[], specialKinds: ProjectKind[] = []): {
  kinds: ProjectKind[];
  hasFlutter: boolean;
  hasDart: boolean;
  firstFlutter: ClassifiedProject | null;
  firstDart: ClassifiedProject | null;
} {
  const kinds = new Set<ProjectKind>(specialKinds);
  for (const project of projects) kinds.add(project.kind);
  const hasFlutter = kinds.has("flutter");
  const hasDart = kinds.has("dart");
  return {
    kinds: [...kinds].filter(kind => kind !== "unknown"),
    hasFlutter,
    hasDart,
    firstFlutter: projects.find(project => project.kind === "flutter") ?? null,
    firstDart: projects.find(project => project.kind === "dart") ?? null,
  };
}

export function parseAnalysisExclusions(content: string): string[] {
  const block = yamlSection(content, "exclude");
  return block.split("\n")
    .map(line => line.match(/^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/)?.[1]?.trim())
    .filter((value): value is string => !!value && (!value.includes("*") || (value.endsWith("/**") && !value.slice(0, -3).includes("*"))))
    .map(value => value.endsWith("/**") ? value.slice(0, -3).replace(/\/$/, "") : value);
}

export function detectSpecialWorkspaceMarkers(names: Set<string>): ProjectKind[] {
  const kinds: ProjectKind[] = [];
  if (names.has(".jiri_root")) kinds.push("fuchsia");
  if (names.has("WORKSPACE") || names.has("WORKSPACE.bazel")) kinds.push("bazel");
  if (names.has("README.dart-sdk") && names.has("DEPS")) kinds.push("dart-sdk");
  return kinds;
}

export function resolvePubWorkspaceRoot(project: ClassifiedProject, projects: ClassifiedProject[]): ClassifiedProject {
  if (project.resolution !== "workspace") return project;
  const ancestors = projects
    .filter(candidate => candidate.isWorkspaceRoot &&
      (project.path === candidate.path || project.path.startsWith(candidate.path.replace(/\/$/, "") + "/")))
    .sort((a, b) => b.path.length - a.path.length);
  return ancestors[0] ?? project;
}
