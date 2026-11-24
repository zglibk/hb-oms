/** 业务记录与冗余引用使用同一种节点，缺失的引用也能串起关联冲突。 */
export class BusinessCleanupLinks {
  private readonly parents = new Map<string, string>();
  private readonly sizes = new Map<string, number>();

  root(node: string): string {
    let root = node;
    while (this.parents.has(root)) root = this.parents.get(root)!;
    while (node !== root) {
      const parent = this.parents.get(node)!;
      this.parents.set(node, root);
      node = parent;
    }
    return root;
  }

  link(node: string, references: string[]): void {
    for (const reference of references) {
      let left = this.root(node);
      let right = this.root(reference);
      if (left === right) continue;
      if ((this.sizes.get(left) ?? 1) < (this.sizes.get(right) ?? 1)) [left, right] = [right, left];
      this.parents.set(right, left);
      this.sizes.set(left, (this.sizes.get(left) ?? 1) + (this.sizes.get(right) ?? 1));
      this.sizes.delete(right);
    }
  }
}
