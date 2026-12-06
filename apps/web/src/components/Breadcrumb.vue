<template>
  <el-breadcrumb separator="/" class="app-breadcrumb">
    <el-breadcrumb-item
      v-for="(item, i) in items"
      :key="i"
      :to="item.path && i < items.length - 1 ? item.path : undefined"
    >
      {{ item.title }}
    </el-breadcrumb-item>
  </el-breadcrumb>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useUserStore } from '@/stores/user';
import type { MenuNode } from '@/api/auth';

const route = useRoute();
const userStore = useUserStore();

interface Crumb {
  title: string;
  path?: string;
}

/** 在菜单树中查找从根到目标路径的链路 */
function findMenuPath(
  nodes: MenuNode[],
  target: string,
  trail: MenuNode[] = [],
): MenuNode[] | null {
  for (const n of nodes) {
    const cur = [...trail, n];
    if (n.path && n.path === target) return cur;
    if (n.children?.length) {
      const found = findMenuPath(n.children, target, cur);
      if (found) return found;
    }
  }
  return null;
}

const items = computed<Crumb[]>(() => {
  const path = route.path;
  const result: Crumb[] = [{ title: '首页', path: '/home' }];
  if (path === '/home') return result;

  const found = findMenuPath(userStore.menus, path);
  // 详情等非菜单页复用侧栏高亮路径，沿所属菜单补全层级。
  const parentPath = route.meta.activeMenu;
  const trail = found ?? (parentPath && parentPath !== '/home' ? findMenuPath(userStore.menus, parentPath) : null);
  for (const m of trail ?? []) {
    // 动态路由只注册有页面组件的菜单，分组路径只用于标识目录。
    result.push({ title: m.name, path: m.component && m.path ? m.path : undefined });
  }
  if (!found && route.meta.title) result.push({ title: route.meta.title });
  return result;
});
</script>

<style scoped lang="scss">
.app-breadcrumb {
  font-size: var(--hb-font-size-xs);
  line-height: 1;
  /* 仅最后一级（当前页）加粗，前两级常规 */
  :deep(.el-breadcrumb__item:last-child .el-breadcrumb__inner) {
    font-weight: 600;
    color: #303133;
  }
  :deep(.el-breadcrumb__inner) {
    color: #909399;
    font-weight: 400;
  }
}
</style>
