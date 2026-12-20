import { definePlugin, defineRule } from "vite-plus/lint/plugins";

interface AstNode {
  readonly type: string;
  readonly loc?: unknown;
  readonly kind?: string;
  readonly importKind?: string;
  readonly exportKind?: string;
  readonly source?: { readonly value?: unknown } | null;
  readonly specifiers?: readonly AstNode[];
  readonly declaration?: AstNode | null;
  readonly declarations?: readonly AstNode[];
  readonly init?: AstNode | null;
  readonly expression?: AstNode;
  readonly expressions?: readonly AstNode[];
  readonly elements?: readonly (AstNode | null)[];
  readonly properties?: readonly AstNode[];
  readonly value?: AstNode;
  readonly computed?: boolean;
  readonly body?: readonly AstNode[];
}

function isContractImportPath(source: AstNode["source"]): boolean {
  return typeof source?.value === "string" && source.value.endsWith(".contract.ts");
}

function isPureLiteralExpression(node: AstNode | null | undefined): boolean {
  if (!node) {
    return false;
  }
  if (node.type === "Literal") {
    return true;
  }
  if (node.type === "TemplateLiteral") {
    return (node.expressions?.length ?? 0) === 0;
  }
  if (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression") {
    return isPureLiteralExpression(node.expression);
  }
  if (node.type === "ArrayExpression") {
    return (node.elements ?? []).every((el) => el !== null && isPureLiteralExpression(el));
  }
  if (node.type === "ObjectExpression") {
    return (node.properties ?? []).every(
      (prop) => prop.type === "Property" && !prop.computed && isPureLiteralExpression(prop.value),
    );
  }
  return false;
}

function isAllowedContractDeclaration(declaration: AstNode | null | undefined): boolean {
  if (!declaration) {
    return false;
  }
  if (
    declaration.type === "TSInterfaceDeclaration" ||
    declaration.type === "TSTypeAliasDeclaration" ||
    declaration.type === "TSModuleDeclaration"
  ) {
    return true;
  }
  if (declaration.type === "VariableDeclaration" && declaration.kind === "const") {
    return (declaration.declarations ?? []).every((decl) => isPureLiteralExpression(decl.init));
  }
  return false;
}

function isAllowedContractImport(statement: AstNode): boolean {
  if (statement.importKind === "type" || isContractImportPath(statement.source)) {
    return true;
  }
  const specifiers = statement.specifiers ?? [];
  return specifiers.length > 0 && specifiers.every((spec) => spec.importKind === "type");
}

function isAllowedContractStatement(statement: AstNode): boolean {
  if (statement.type === "ImportDeclaration") {
    return isAllowedContractImport(statement);
  }
  if (statement.type === "ExportAllDeclaration") {
    return statement.exportKind === "type" || isContractImportPath(statement.source);
  }
  if (statement.type === "ExportNamedDeclaration") {
    if (statement.source) {
      return statement.exportKind === "type" || isContractImportPath(statement.source);
    }
    return isAllowedContractDeclaration(statement.declaration);
  }
  return isAllowedContractDeclaration(statement);
}

const noCommentsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow comments so code stays self-explanatory through clear naming and named constants.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          context.report({
            loc: comment.loc,
            message:
              "Comments are disallowed. Express intent with clear names, named constants, and low complexity.",
          });
        }
      },
    };
  },
});

const barrelOnlyRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Require package barrel index.ts files to contain only re-exports.",
    },
  },
  create(context) {
    return {
      Program(rawNode) {
        const program = rawNode as unknown as AstNode;
        for (const statement of program.body ?? []) {
          const isReExport =
            statement.type === "ExportAllDeclaration" ||
            (statement.type === "ExportNamedDeclaration" && statement.source !== null);
          if (!isReExport) {
            context.report({
              node: statement as never,
              message:
                "Barrel index.ts files may only contain re-exports (export ... from). Move declarations and logic into a named module.",
            });
          }
        }
      },
    };
  },
});

const contractOnlyRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Require *.contract.ts files to declare only types and pure constant literals.",
    },
  },
  create(context) {
    return {
      Program(rawNode) {
        const program = rawNode as unknown as AstNode;
        for (const statement of program.body ?? []) {
          if (!isAllowedContractStatement(statement)) {
            context.report({
              node: statement as never,
              message:
                "*.contract.ts files may only contain type imports, type/interface declarations, and pure constant literals.",
            });
          }
        }
      },
    };
  },
});

const testFilesOnlyRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description: "Require every file under tests/ to be a *.test.ts file.",
    },
  },
  create(context) {
    return {
      Program(rawNode) {
        if (!context.filename.endsWith(".test.ts")) {
          context.report({
            node: rawNode as never,
            message:
              "tests/ holds *.test.ts files only. Keep a helper used by one test inside that test, and put anything shared by several tests in simulation/.",
          });
        }
      },
    };
  },
});

export default definePlugin({
  meta: { name: "guardrails" },
  rules: {
    "no-comments": noCommentsRule,
    "barrel-only": barrelOnlyRule,
    "contract-only": contractOnlyRule,
    "test-files-only": testFilesOnlyRule,
  },
});
