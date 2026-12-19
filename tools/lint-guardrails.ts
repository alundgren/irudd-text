import { definePlugin, defineRule } from "vite-plus/lint/plugins";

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

export default definePlugin({
  meta: { name: "guardrails" },
  rules: {
    "no-comments": noCommentsRule,
  },
});
