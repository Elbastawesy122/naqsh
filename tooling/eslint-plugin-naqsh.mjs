/**
 * Naqsh security guardrails for ESLint (owned by F0).
 *
 * These rules are mandatory (spec §23.5 F0) and must never be disabled,
 * downgraded or bypassed with inline `eslint-disable` comments.
 * `tooling/__tests__/eslint-guardrails.test.mjs` enforces that.
 *
 * - naqsh/no-unsafe-raw-query: forbids Prisma `$queryRawUnsafe` (and its
 *   sibling `$executeRawUnsafe`). Use the tagged-template `$queryRaw`
 *   with `Prisma.sql` so that values are always parameterised.
 * - naqsh/no-dangerously-set-inner-html: forbids React
 *   `dangerouslySetInnerHTML` in any form (JSX prop, object property,
 *   destructuring or member access).
 */

const UNSAFE_RAW = /^\$(queryRawUnsafe|executeRawUnsafe)$/;
const INNER_HTML = 'dangerouslySetInnerHTML';

/** Returns the static name of a property/key node, or null if dynamic. */
function staticName(node, computed) {
  if (!node) return null;
  if (!computed && node.type === 'Identifier') return node.name;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

/** Builds a rule that reports member access, object keys and JSX attributes matching `test`. */
function forbidName({ test, messageId, message, jsx }) {
  return {
    meta: {
      type: 'problem',
      docs: { description: message },
      schema: [],
      messages: { [messageId]: message },
    },
    create(context) {
      const report = (node) => context.report({ node, messageId });
      const visitors = {
        MemberExpression(node) {
          const name = staticName(node.property, node.computed);
          if (name !== null && test(name)) report(node.property);
        },
        Property(node) {
          const name = staticName(node.key, node.computed);
          if (name !== null && test(name)) report(node.key);
        },
      };
      if (jsx) {
        visitors.JSXAttribute = (node) => {
          if (node.name?.type === 'JSXIdentifier' && test(node.name.name)) report(node.name);
        };
      }
      return visitors;
    },
  };
}

const plugin = {
  meta: { name: 'eslint-plugin-naqsh', version: '1.0.0' },
  rules: {
    'no-unsafe-raw-query': forbidName({
      test: (name) => UNSAFE_RAW.test(name),
      messageId: 'unsafeRawQuery',
      message:
        'Prisma $queryRawUnsafe/$executeRawUnsafe are forbidden. Use the tagged template $queryRaw with Prisma.sql so values are parameterised.',
      jsx: false,
    }),
    'no-dangerously-set-inner-html': forbidName({
      test: (name) => name === INNER_HTML,
      messageId: 'dangerousHtml',
      message:
        'dangerouslySetInnerHTML is forbidden. Render text through React (it escapes by default).',
      jsx: true,
    }),
  },
};

export const guardrailRules = {
  'naqsh/no-unsafe-raw-query': 'error',
  'naqsh/no-dangerously-set-inner-html': 'error',
};

export default plugin;
