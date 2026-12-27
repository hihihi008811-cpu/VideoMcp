// A browser's page translation (Chrome on a phone) moves text into its own elements. React
// then fails to remove or insert next to text it no longer finds, and the page goes blank.
// These two changes let such a step pass, for text only: translation never moves elements.
const remove = Node.prototype.removeChild;
Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
  if (child.nodeType === Node.TEXT_NODE && child.parentNode !== this) return child;
  return remove.call(this, child) as T;
};

const insert = Node.prototype.insertBefore;
Node.prototype.insertBefore = function <T extends Node>(
  this: Node,
  node: T,
  before: Node | null,
): T {
  const moved = before?.nodeType === Node.TEXT_NODE && before.parentNode !== this;
  return insert.call(this, node, moved ? null : before) as T;
};
