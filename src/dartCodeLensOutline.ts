/**
 * Dart-specific CodeLens discovery ported from Dart-Code's MainCodeLensProvider,
 * TestCodeLensProvider, TestOutlineVisitor and test-name helpers.
 *
 * This module owns Outline semantics only. Acode rendering and command execution
 * remain in codeLensRenderer.ts.
 */
type DartOutlineCodeLens = {
  range: { start: { line: number; character: number }; end: { line: number; character: number } };
  command?: { title: string; command: string; arguments?: unknown[] };
  data?: unknown;
};

type TestNameSegment = { name: string; isDynamic: boolean };
type TestOutlineInfo = {
  isDynamic: boolean;
  segments: TestNameSegment[];
  isOutlineNodeNotFromMainFunction: boolean;
  fullName: string;
  isGroup: boolean;
  range: any;
};

const dartInterpolationPattern = /\$(?:[A-Za-z_]\w*|\{[\s\S]*?\})/;
const regexEscapedInterpolationExpressionPattern = /(?:\\\$(?:[A-Za-z_]\w*|\\\{[\s\S]*?\\\}))+/g;

function stripSourceQuotes(value: string): string {
  for (const quote of ["'''", '"""']) {
    if (value.startsWith(quote) && value.endsWith(quote) && value.length >= quote.length * 2) {
      return value.substring(quote.length, value.length - quote.length)
        .replace(/\r\n|\r/g, "\n").replace(/^[ \t]*\n/, "");
    }
  }
  if (value.startsWith("'''") || value.endsWith("'''") ||
      value.startsWith('"""') || value.endsWith('"""')) return value;
  for (const quote of ["'", '"']) {
    if (value.startsWith(quote) && value.endsWith(quote) && value.length >= quote.length * 2) {
      return value.substring(quote.length, value.length - quote.length);
    }
  }
  return value;
}

// Port of Dart-Code's parseTestNameFromOutline().
function parseTestNameFromOutline(elementName: string): TestNameSegment | null {
  if (!elementName) return null;
  const openParen = elementName.indexOf("(");
  const closeParen = elementName.lastIndexOf(")");
  if (openParen === -1 || closeParen === -1 || openParen >= closeParen) return null;

  elementName = elementName.substring(openParen + 2, closeParen - 1);
  let unparenthesized = elementName;
  while (unparenthesized.startsWith("(") && unparenthesized.endsWith(")") && unparenthesized.length >= 2) {
    unparenthesized = unparenthesized.substring(1, unparenthesized.length - 1).trim();
  }
  const startsWithQuote = unparenthesized.startsWith("'") || unparenthesized.startsWith('"') ||
    unparenthesized.startsWith("r'") || unparenthesized.startsWith('r"');
  const endsWithQuote = unparenthesized.endsWith("'") || unparenthesized.endsWith('"');
  const minQuotedLength = unparenthesized.startsWith("r") ? 3 : 2;
  const hasSourceQuotes = startsWithQuote && endsWithQuote && unparenthesized.length >= minQuotedLength;
  elementName = stripSourceQuotes(elementName);
  return {
    isDynamic: hasSourceQuotes && dartInterpolationPattern.test(elementName),
    name: elementName,
  };
}

// Mirrors Dart-Code's TestOutlineVisitor. Compilation-unit and function
// scopes are restored on exit, and invalid test nodes do not leak children.
class TestOutlineVisitor {
  readonly tests: TestOutlineInfo[] = [];
  private readonly segments: TestNameSegment[] = [];
  private topLevelMain: any = undefined;
  private isInsideTopLevelMain = false;

  visit(outline: any): void {
    this.tests.length = 0;
    this.segments.length = 0;
    this.topLevelMain = undefined;
    this.isInsideTopLevelMain = false;
    this.visitNode(outline);
  }

  private visitChildren(outline: any): void {
    if (Array.isArray(outline?.children)) {
      for (const child of outline.children) this.visitNode(child);
    }
  }

  private visitNode(outline: any): void {
    switch (outline?.element?.kind) {
      case "COMPILATION_UNIT":
        this.topLevelMain = outline.children?.find((child: any) =>
          child?.element?.kind === "FUNCTION" && child.element.name === "main");
        this.visitChildren(outline);
        break;
      case "FUNCTION": {
        const wasInsideTopLevelMain = this.isInsideTopLevelMain;
        this.isInsideTopLevelMain = outline === this.topLevelMain;
        try {
          this.visitChildren(outline);
        } finally {
          this.isInsideTopLevelMain = wasInsideTopLevelMain;
        }
        break;
      }
      case "UNIT_TEST_TEST":
      case "UNIT_TEST_GROUP":
        this.addTest(outline);
        break;
      case "CLASS":
      case "CLASS_TYPE_ALIAS":
      case "CONSTRUCTOR":
      case "CONSTRUCTOR_INVOCATION":
      case "ENUM":
      case "ENUM_CONSTANT":
      case "EXTENSION":
      case "FIELD":
      case "FILE":
      case "FUNCTION_INVOCATION":
      case "FUNCTION_TYPE_ALIAS":
      case "GETTER":
      case "LABEL":
      case "LIBRARY":
      case "LOCAL_VARIABLE":
      case "METHOD":
      case "MIXIN":
      case "PARAMETER":
      case "PREFIX":
      case "SETTER":
      case "TOP_LEVEL_VARIABLE":
      case "TYPE_PARAMETER":
      case "TYPE_ALIAS":
        this.visitChildren(outline);
        break;
      case "UNKNOWN":
      default:
        // Dart-Code's OutlineVisitor delegates UNKNOWN nodes to
        // visitUnknown(), whose default implementation visits children.
        this.visitChildren(outline);
        break;
    }
  }

  private addTest(outline: any): void {
    const parsedName = parseTestNameFromOutline(outline?.element?.name ?? "");
    if (!parsedName?.name || !outline?.element?.range) return;

    this.segments.push(parsedName);
    const segments = this.segments.slice();
    const fullName = segments.map(segment => segment.name).join(" ");
    const isDynamic = segments.some(segment => segment.isDynamic);
    const isGroup = outline.element.kind === "UNIT_TEST_GROUP";
    const range = outline.codeRange || outline.range || outline.element.range;
    if (range?.start) {
      this.tests.push({
        isDynamic,
        segments,
        isOutlineNodeNotFromMainFunction: !this.isInsideTopLevelMain,
        fullName,
        isGroup,
        range,
      });
    }
    try {
      this.visitChildren(outline);
    } finally {
      this.segments.pop();
    }
  }
}

export function isDartCodeTestFile(uri: string): boolean {
  let filePath = "";
  try { filePath = decodeURIComponent(new URL(uri).pathname); } catch { return false; }
  // Dart-Code's default isTestFile() rule: a _test.dart file must be
  // under test, integration_test, or test_driver.
  const pathSegments = filePath.split("/").filter(Boolean);
  const hasTestDirectory = pathSegments.slice(0, -1).some(segment =>
    ["test", "integration_test", "test_driver"].includes(segment.toLowerCase()));
  return filePath.toLowerCase().endsWith("_test.dart") && hasTestDirectory;
}

export function buildDartOutlineCodeLenses(uri: string, outline: any, includeTests: boolean, launchTemplates: Array<{ target: string; title: string; config: Record<string, any>; workspacePath: string }> = []): DartOutlineCodeLens[] {
  if (!outline?.element || !Array.isArray(outline.children)) return [];
  const lenses: DartOutlineCodeLens[] = [];

  // Port of MainCodeLensProvider: anchor to the declaration codeRange.
  const mainFunction = outline.children.find((node: any) =>
    node?.element?.kind === "FUNCTION" && node.element.name === "main");
  if (mainFunction?.codeRange?.start) {
    const templates = launchTemplates.filter(template =>
      template.target === (isDartCodeTestFile(uri) ? "run-test-file" : "run-file"));
    if (!templates.some(template => template.title.toLowerCase() === "run")) {
      lenses.push({
        range: mainFunction.codeRange,
        command: { title: "Run", command: "termuxRuntime.runMain", arguments: [{ uri }] },
      });
    }
    for (const template of templates) {
      lenses.push({
        range: mainFunction.codeRange,
        command: {
          title: template.title,
          command: "termuxRuntime.runLaunchConfig",
          arguments: [{ uri, config: template.config, workspacePath: template.workspacePath, isTestFile: template.target === "run-test-file" }],
        },
      });
    }
  }

  if (!includeTests || !isDartCodeTestFile(uri)) return lenses;

  const visitor = new TestOutlineVisitor();
  visitor.visit(outline);
  for (const test of visitor.tests) {
    if (!test.range?.start) continue;
    const testTemplates = launchTemplates.filter(template => template.target === "run-test");
    if (!testTemplates.some(template => template.title.toLowerCase() === "run")) {
      lenses.push({
        range: test.range,
        command: {
          title: "Run",
          command: "termuxRuntime.runTest",
          arguments: [{
            uri, segments: test.segments, isDynamic: test.isDynamic, isGroup: test.isGroup,
            isOutlineNodeNotFromMainFunction: test.isOutlineNodeNotFromMainFunction, name: test.fullName,
          }],
        },
      });
    }
    for (const template of testTemplates) {
      lenses.push({
        range: test.range,
        command: {
          title: template.title,
          command: "termuxRuntime.runLaunchConfig",
          arguments: [{
            uri, config: template.config, workspacePath: template.workspacePath,
            test: {
              segments: test.segments, isGroup: test.isGroup,
              isOutlineNodeNotFromMainFunction: test.isOutlineNodeNotFromMainFunction,
              name: test.fullName,
            },
          }],
        },
      });
    }
  }
  return lenses;
}


