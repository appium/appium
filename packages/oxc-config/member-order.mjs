// Check runtime declarations only. A fixer could change initialization order.
const declarations = new Set(['FunctionDeclaration', 'ClassDeclaration', 'VariableDeclaration']);

function checkOrder(context, nodes, isPublic, message) {
  let hasPublic = false;
  for (const node of nodes.toReversed()) {
    const visible = isPublic(node);
    if (visible) {
      hasPublic = true;
    } else if (visible === false && hasPublic) {
      context.report({node, message});
    }
  }
}

function isExport(node) {
  if (node.type === 'ExportDefaultDeclaration') {
    return true;
  }
  if (node.type === 'ExportNamedDeclaration' && declarations.has(node.declaration?.type)) {
    return true;
  }
  if (declarations.has(node.type)) {
    return false;
  }
}

function isPublicMember(node) {
  if (node.key) {
    return (
      node.key.type !== 'PrivateIdentifier' && node.accessibility !== 'private' && node.accessibility !== 'protected'
    );
  }
}

export default {
  meta: {name: 'appium'},
  rules: {
    'member-order': {
      create(context) {
        return {
          Program(node) {
            checkOrder(context, node.body, isExport, 'Place module helpers after exported declarations.');
          },
          ClassBody(node) {
            checkOrder(context, node.body, isPublicMember, 'Place private and protected members after public members.');
          },
        };
      },
    },
  },
};
