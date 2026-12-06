import { defineStore } from 'pinia';

/** 标签栏中一个已访问的页面 */
export interface TabItem {
  /** 路由路径，作为标签的唯一标识 */
  path: string;
  /** 最近一次访问的完整地址，包含查询参数和锚点 */
  fullPath: string;
  /** 显示标题 */
  title: string;
  /** 路由 name，用于 keep-alive 缓存控制 */
  name?: string;
  /** 固定标签，不可关闭（如首页） */
  affix?: boolean;
}

interface TagsState {
  visitedTabs: TabItem[];
}

export const useTagsStore = defineStore('tags', {
  state: (): TagsState => ({
    visitedTabs: [{ path: '/home', fullPath: '/home', title: '首页', name: 'Home', affix: true }],
  }),

  actions: {
    /** 记录访问地址，每个路由路径保留一个标签。 */
    addTab(tab: TabItem) {
      if (!tab.path) return;
      const existing = this.visitedTabs.find((t) => t.path === tab.path);
      if (existing) existing.fullPath = tab.fullPath;
      else this.visitedTabs.push(tab);
    },

    /**
     * 关闭标签。返回应跳转的下一个标签（若关闭的是当前激活标签），
     * 否则返回 null。
     */
    removeTab(path: string): TabItem | null {
      const idx = this.visitedTabs.findIndex((t) => t.path === path);
      if (idx < 0) return null;
      if (this.visitedTabs[idx].affix) return null;
      this.visitedTabs.splice(idx, 1);
      // 返回相邻标签供调用方决定跳转
      return this.visitedTabs[idx] || this.visitedTabs[idx - 1] || null;
    },

    /** 关闭其它非固定标签 */
    removeOthers(path: string) {
      this.visitedTabs = this.visitedTabs.filter(
        (t) => t.affix || t.path === path,
      );
    },

    /** 关闭全部非固定标签 */
    removeAll() {
      this.visitedTabs = this.visitedTabs.filter((t) => t.affix);
    },
  },
});
