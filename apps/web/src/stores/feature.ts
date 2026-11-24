import { defineStore } from 'pinia';
import { getFeatureFlags, type FeatureFlags } from '@/api/system';
import { AUTO_SCROLL_SPEED_DEFAULT } from '@hb-oms/shared';

/**
 * 业务字段开关（系统配置 → 业务字段）。
 *
 * 管理员在系统配置里关掉某个字段后，全系统的录入框 / 表格列 / 导出列一并隐藏。
 * 页面统一经 `composables/useFeatureFlags` 取值，**禁止各页自行请求接口**。
 *
 * 口径：这是**录入与展示**开关，不删除库里已有的数据——停用期间表单仍原样回传
 * 既有值（见各页注释），重新启用后历史数据完好可见。
 *
 * 新增开关只需在 FeatureFlags 接口与下方 DEFAULTS 各加一项，本文件其余逻辑不用动。
 */

/** 本地缓存键：首屏先用上次的值渲染，避免"列闪一下再消失" */
const STORAGE_KEY = 'hb-oms-feature-flags';

/**
 * 缺省一律**启用**——新库/首次访问/接口没答上来时，不该凭空少字段。
 *
 * ⚠️ 本对象已不全是布尔（2026-08-14 起有换算系数与默认单位）：
 * 下面的类型校验按**本对象里同键的类型**判断，加非布尔项不用改逻辑，
 * 但**新增项必须在这里给出正确类型的缺省值**，否则会被当成脏值丢弃。
 */
const DEFAULTS: FeatureFlags = {
  colorFieldEnabled: true,
  customerDrawingNoEnabled: true,
  customerNameHidden: false,
  // 呆滞品颜色**独立开关**，与 colorFieldEnabled 互不影响
  dullStockColorEnabled: true,
  productRequirementEnabled: true,
  // 默认恢复全量查询；管理员可在系统配置中重新启用半年日期范围
  defaultDateFilterEnabled: false,
  // 换算系数缺省 25（我司口径，非国标 25.4）；默认查看单位缺省 mm（内部存储口径）
  inchToMm: 25,
  dimensionViewUnit: 'mm',
  // 送货单默认模板：客户资料未单独绑定模板时用它（版式见 constants/delivery-note.ts）
  deliveryTemplateDefault: 'generic',
  homeOwedScrollSpeed: AUTO_SCROLL_SPEED_DEFAULT,
  homeOutsourceScrollSpeed: AUTO_SCROLL_SPEED_DEFAULT,
  screenOverdueScrollSpeed: AUTO_SCROLL_SPEED_DEFAULT,
  screenOutsourceScrollSpeed: AUTO_SCROLL_SPEED_DEFAULT,
  changelogScrollSpeed: AUTO_SCROLL_SPEED_DEFAULT,
};

type FeatureState = FeatureFlags & {
  /** 是否已从服务端拉到过真实值（缓存值不算） */
  loaded: boolean;
  /** 丢弃晚到的旧请求，避免覆盖刚保存的设置。 */
  loadVersion: number;
};

const FLAG_KEYS = Object.keys(DEFAULTS) as Array<keyof FeatureFlags>;

/** 读本地缓存；缺项/损坏的键各自回落到默认值 */
function readCache(): FeatureFlags {
  const out = { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const cached = JSON.parse(raw) as Partial<FeatureFlags>;
      for (const k of FLAG_KEYS) {
        // 按 DEFAULTS 里同键的类型校验，**不要写死 'boolean'**：
        // 换算系数是数字、默认单位是字符串，写死布尔会把它们静默丢掉
        if (typeof cached?.[k] === typeof DEFAULTS[k]) (out as any)[k] = cached[k];
      }
    }
  } catch {
    // localStorage 不可用或内容损坏时忽略，走默认值
  }
  return out;
}

export const useFeatureStore = defineStore('feature', {
  state: (): FeatureState => ({ ...readCache(), loaded: false, loadVersion: 0 }),

  actions: {
    /** 拉取开关（进入后台布局时调用一次；管理员保存配置后再调一次立即生效） */
    async load() {
      const version = ++this.loadVersion;
      try {
        const flags = await getFeatureFlags();
        if (version !== this.loadVersion) return;
        for (const k of FLAG_KEYS) {
          // 后端漏回某个键时保留当前值，不要静默变成 undefined；
          // 类型按 DEFAULTS 同键判断（本对象已含数字与字符串项）
          if (typeof flags?.[k] === typeof DEFAULTS[k]) (this as any)[k] = flags[k];
        }
        this.loaded = true;
        this.cache();
      } catch {
        // 接口失败保留上次缓存值：一次网络抖动不该把字段整片藏起来
      }
    },

    setCustomerNameHidden(hidden: boolean) {
      this.loadVersion += 1;
      this.customerNameHidden = hidden;
      this.cache();
    },

    cache() {
      try {
        const snapshot = Object.fromEntries(FLAG_KEYS.map((key) => [key, this[key]]));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
      } catch {
        // 无法写入缓存时，下次仍从服务端恢复。
      }
    },
  },
});
