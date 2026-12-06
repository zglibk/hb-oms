import { ref } from 'vue';
import type { TableInstance } from 'element-plus';

type AppTableInstance = { tableRef?: TableInstance };

/** 筛选和翻页时回到第一行，保留横向位置。 */
export function useTableViewport(load: () => Promise<void>) {
  const table = ref<AppTableInstance | AppTableInstance[]>();

  function getTable() {
    // 列表按页签循环渲染时，只有当前页签创建表格，模板引用仍为数组。
    const current = table.value;
    return (Array.isArray(current) ? current[0] : current)?.tableRef;
  }

  function loadFromTop() {
    getTable()?.setScrollTop(0);
    return load();
  }

  return { table, getTable, loadFromTop };
}
