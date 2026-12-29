import { parse as parseYaml } from "yaml";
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

type YamlMap = Record<string, unknown>;

function parseMap(content: string): YamlMap {
  try {
    const value: unknown = parseYaml(content);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as YamlMap
      : {};
  } catch {
    return {};
  }
}

function asMap(value: unknown): YamlMap {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as YamlMap
    : {};
}

function scalar(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") return String(value);
  return null;
}

function referencesFlutter(pubspec: YamlMap): boolean {
  const names = ["flutter", "flutter_test", "flutter_goldens", "sky_engine"];
  return [asMap(pubspec.dependencies), asMap(pubspec.dev_dependencies)]
    .some(dependencies => names.some(name => Object.prototype.hasOwnProperty.call(dependencies, name)));
}

export function classifyProject(project: ProjectFolder): ClassifiedProject {
  const pubspec = parseMap(project.pubspec ?? "");
  const dependencies = asMap(pubspec.dependencies);
  const devDependencies = asMap(pubspec.dev_dependencies);
  const environment = asMap(pubspec.environment);
  const workspaceMembers = Array.isArray(pubspec.workspace)
    ? pubspec.workspace.filter((member): member is string => typeof member === "string")
    : [];
  const isFlutter = referencesFlutter(pubspec) || project.hasFlutterCreate || project.hasFlutterSdkMarkers;

  return {
    ...project,
    name: scalar(pubspec.name),
    kind: isFlutter ? "flutter" : project.pubspec ? "dart" : "unknown",
    dartConstraint: scalar(environment.sdk),
    flutterConstraint: scalar(environment.flutter),
    resolution: scalar(pubspec.resolution),
    workspaceMembers,
    dependencyCount: Object.keys(dependencies).length,
    devDependencyCount: Object.keys(devDependencies).length,
    isWorkspaceRoot: workspaceMembers.length > 0,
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

/** Return only whole-folder exclusions, matching Dart-Code's analyzer.exclude handling. */
export function parseAnalysisExclusions(content: string): string[] {
  const analyzer = asMap(parseMap(content).analyzer);
  const rawExclusions = analyzer.exclude;
  if (!Array.isArray(rawExclusions)) return [];

  const exclusions = new Set<string>();
  for (const raw of rawExclusions) {
    if (typeof raw !== "string") continue;
    let exclusion = raw.trim();
    if (!exclusion) continue;
    if (exclusion.endsWith("/**")) exclusion = exclusion.slice(0, -3).replace(/\/$/, "");
    // A pattern that still contains a wildcard does not exclude the whole folder.
    if (!exclusion.includes("*") && !exclusion.includes("?")) exclusions.add(exclusion);
  }
  return [...exclusions];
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
