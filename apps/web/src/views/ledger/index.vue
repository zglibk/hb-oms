<template>
  <div class="page page--table-viewport">
    <!-- 查询条件：常用条件固定一行，其余折叠到「更多」。收起时若折叠区里有条件生效，
         按钮上显示个数，避免「列表被隐藏条件筛过却不自知」 -->
    <el-card shadow="never" class="filter-card">
      <el-form :inline="true" class="filter-bar" @submit.prevent="runKeywordSearch">
        <el-form-item label="关键字">
          <el-input
            v-model="query.keyword" clearable style="width: 240px"
            placeholder="订单号/客户/生产单号/产品代码/名称"
            @input="scheduleKeywordSearch" @keyup.enter="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item label="交期">
          <el-date-picker
            v-model="deliveryRange" type="daterange" value-format="YYYY-MM-DD"
            start-placeholder="开始" end-placeholder="结束" style="width: 230px" @change="runKeywordSearch"
          />
        </el-form-item>
        <el-form-item class="ledger-checks">
          <el-checkbox v-model="query.onlyOwed" @change="runKeywordSearch">只看有欠数</el-checkbox>
          <el-checkbox v-model="query.onlyOverdue" @change="runKeywordSearch">只看逾期</el-checkbox>
          <el-checkbox v-model="query.hasFinishedInbound" @change="runKeywordSearch">成品入库</el-checkbox>
          <el-checkbox v-model="query.hasFinishedOutbound" @change="runKeywordSearch">成品出货</el-checkbox>
        </el-form-item>
        <el-form-item>
          <el-button size="small" type="primary" :icon="Search" @click="runKeywordSearch">查询</el-button>
          <el-button
            size="small" v-permission="'ledger:export'" plain :icon="Download"
            :loading="exporting" @click="onExport"
          >导出</el-button>
          <filter-more-toggle v-model="showMoreFilters" :count="moreFilterCount" />
          <el-button size="small" @click="resetFilters">重置</el-button>
        </el-form-item>
      </el-form>

      <Transition name="filter-more-fade">
        <el-form v-show="showMoreFilters" :inline="true" class="filter-bar filter-more" @submit.prevent="runKeywordSearch">
          <el-form-item label="业务员">
            <el-input v-model="query.salesman" clearable style="width: 100px" @clear="runKeywordSearch" @keyup.enter="runKeywordSearch" />
          </el-form-item>
          <el-form-item label="跟单员">
            <el-input v-model="query.merchandiser" clearable style="width: 100px" @clear="runKeywordSearch" @keyup.enter="runKeywordSearch" />
          </el-form-item>
          <el-form-item label="表面处理">
            <el-select v-model="query.surfaceType" clearable placeholder="全部" style="width: 120px" @change="runKeywordSearch">
              <el-option v-for="o in surfaceDict" :key="o.value" :label="o.label" :value="o.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="装配车间">
            <el-select v-model="query.assemblyWorkshop" clearable placeholder="全部" style="width: 110px" @change="runKeywordSearch">
              <el-option v-for="o in workshopDict" :key="o.value" :label="o.label" :value="o.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="产品类型">
            <el-select v-model="query.productType" clearable placeholder="全部" style="width: 110px" @change="runKeywordSearch">
              <el-option v-for="o in PRODUCT_TYPE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
            </el-select>
          </el-form-item>
        </el-form>
      </Transition>
    </el-card>


    <!-- 汇总卡：当前筛选口径的整体六数（不受分页影响）。版式见 AppStatCard -->
    <div class="table-viewport-summary">
      <app-stat-card color="slate" :value="summary.rows" label="台账行数">
        <template #icon><el-icon><Document /></el-icon></template>
      </app-stat-card>
      <app-stat-card color="blue" :value="summary.totalQty" label="订单数(支)">
        <template #icon><el-icon><Goods /></el-icon></template>
      </app-stat-card>
      <app-stat-card color="green" :value="summary.totalIn" label="完成数(支)">
        <template #icon><el-icon><CircleCheckFilled /></el-icon></template>
      </app-stat-card>
      <app-stat-card color="teal" :value="summary.totalStock" label="库存数(支)">
        <template #icon><el-icon><Box /></el-icon></template>
      </app-stat-card>
      <app-stat-card color="amber" :value="summary.totalProductionOwed" label="成品欠数(支)">
        <template #icon><el-icon><Tools /></el-icon></template>
      </app-stat-card>
      <app-stat-card color="red" :value="summary.totalDeliveryOwed" label="发货欠数(支)">
        <template #icon><el-icon><Van /></el-icon></template>
      </app-stat-card>
    </div>

    <el-card shadow="never" class="table-viewport-card">
      <div class="tip-bar">
        <div class="tip-bar__left">
          <el-icon><InfoFilled /></el-icon>
          <span>
            <b>外发回厂数</b>按零件支数计，组装与仓库数量按成品支数计。
            悬停外发回厂数可看欠数，点行首箭头看逐笔明细。
          </span>
        </div>
        <div class="tip-bar__right">
          <span class="dim-unit-label">点击列头排序；取消排序恢复下单日期降序</span>
          <span class="dim-unit-label">规格单位</span>
          <el-radio-group v-model="dimViewUnit" size="small">
            <el-radio-button :value="DIMENSION_UNIT.MM">mm</el-radio-button>
            <el-radio-button :value="DIMENSION_UNIT.INCH">寸</el-radio-button>
          </el-radio-group>
        </div>
      </div>
      <app-table
        ref="table"
        viewport
        class="ledger-table"
        :data="list" v-loading="loading" border stripe
        :serial-width="48"
        :page="query.page" :page-size="query.pageSize" row-key="orderProductId"
        :default-sort="{ prop: 'orderDate', order: 'descending' }"
        @sort-change="onSortChange"
        @expand-change="onExpandChange"
      >
        <!-- 行内展开：部件组明细（随主行返回）+ 该产品行的出入库 / 外发 / 装配三条流水，
             流水展开时才加载（§5.1） -->
        <el-table-column type="expand" width="32" fixed="left">
          <template #default="{ row }">
            <div v-loading="detailLoadingId === row.orderProductId" class="app-table-detail">
              <!-- 部件组明细：工艺属性在组级；卡口外轨、内轨的回厂进度继续拆到左/右。 -->
              <div class="app-table-detail__section">
                <div class="app-table-detail__title">部件组明细（工艺属性与外发回厂进度）</div>
                <table v-if="row.partGroups?.length" class="app-table-detail__table">
                  <thead>
                    <tr><th>产品代码</th><th>产品类型</th><th>组类型</th><th>生产图号</th><th>版本</th><th>料厚</th><th>边别</th><th>部件数量(支)</th><th>已回货(支)</th><th>外发欠数(支)</th></tr>
                  </thead>
                  <tbody>
                    <template v-for="g in row.partGroups" :key="g.orderPartGroupId">
                      <tr v-for="item in g.sideProgress" :key="item.legacyUnassigned ? 'legacy' : item.side">
                        <td>{{ row.itemNo || '—' }}</td>
                        <td>{{ dictLabels(PRODUCT_TYPE_OPTIONS, parseProductTypes(row.productType)) }}</td>
                        <td class="app-table-detail__center">{{ partGroupLabel(g.groupType) || '—' }}</td>
                        <td>{{ g.drawingNo || '—' }}</td>
                        <td class="app-table-detail__center">{{ g.drawingVersion || '—' }}</td>
                        <td class="app-table-detail__center">{{ g.materialThickness || '—' }}</td>
                        <td class="app-table-detail__center">{{ outsourceSideText(item) }}</td>
                        <td class="app-table-detail__center">{{ item.legacyUnassigned ? '—' : item.qtyPcs }}</td>
                        <td class="app-table-detail__center">
                          <span v-if="g.outsourceOwed == null && item.returnedQty === 0" class="num-na">—</span>
                          <span v-else :class="{ 'num-ok': item.returnedQty > 0 }">{{ item.returnedQty }}</span>
                        </td>
                        <td class="app-table-detail__center">
                          <span v-if="item.outsourceOwed != null" :class="owedClass(item.outsourceOwed)">{{ item.outsourceOwed }}</span>
                          <span v-else-if="g.outsourceOwed != null && !item.legacyUnassigned" class="num-na" title="有历史回厂数量未分配边别，无法核算本边欠数">待核</span>
                          <span v-else class="num-na">—</span>
                        </td>
                      </tr>
                    </template>
                  </tbody>
                </table>
                <div v-else class="app-table-detail__empty">该产品没有部件组</div>
              </div>

              <template v-if="detailCache[row.orderProductId]">
                <div class="app-table-detail__section">
                  <div class="app-table-detail__title">成品出入库流水（仅已确认单据）</div>
                  <table v-if="detailCache[row.orderProductId].finished.length" class="app-table-detail__table">
                    <thead>
                      <tr><th>单号</th><th>类型</th><th>日期</th><th>边别</th><th>方向</th><th>数量(支)</th><th>被冲原单</th><th>制单人</th><th>备注</th></tr>
                    </thead>
                    <tbody>
                      <tr v-for="(f, i) in detailCache[row.orderProductId].finished" :key="i">
                        <td>{{ f.docNo || '—' }}</td>
                        <td><color-tag :seed="f.bizType || 'unknown'">{{ labelOf(FINISHED_BIZ_TYPE_OPTIONS, f.bizType) }}</color-tag></td>
                        <td class="app-table-detail__center">{{ f.docDate || '—' }}</td>
                        <td class="app-table-detail__center">
                          <color-tag v-if="f.side" :seed="f.side">{{ sideLabel(f.side) || '—' }}</color-tag>
                          <span v-else>—</span>
                        </td>
                        <td class="app-table-detail__center">
                          <el-tag size="small" :type="f.direction > 0 ? 'success' : 'danger'" disable-transitions>
                            {{ f.direction > 0 ? '入库' : '出库' }}
                          </el-tag>
                        </td>
                        <td class="app-table-detail__center">{{ f.quantity }}</td>
                        <td>{{ f.originDocNo || '—' }}</td>
                        <td class="app-table-detail__center">
                          <color-tag v-if="f.creatorName" :seed="f.creatorName">{{ f.creatorName }}</color-tag>
                          <span v-else>—</span>
                        </td>
                        <td class="app-table-detail__ellipsis" :title="f.remark || ''">{{ f.remark || '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-else class="app-table-detail__empty">暂无已确认的出入库单据</div>
                </div>

                <div class="app-table-detail__section">
                  <div class="app-table-detail__title">外发回厂流水（逐笔；卡口外轨、内轨按左/右）</div>
                  <table v-if="detailCache[row.orderProductId].outsource.length" class="app-table-detail__table">
                    <thead>
                      <tr><th>部件组</th><th>边别</th><th>回厂日期</th><th>加工商</th><th>表面处理</th><th v-if="colorEnabled">颜色</th><th>重量(kg)</th><th>单重(kg/支)</th><th>数量(支)</th><th>登记人</th><th>备注</th></tr>
                    </thead>
                    <tbody>
                      <tr v-for="o in detailCache[row.orderProductId].outsource" :key="o.id">
                        <td class="app-table-detail__center">{{ partGroupLabel(o.groupType) || '—' }}</td>
                        <td class="app-table-detail__center"><color-tag :seed="o.side || 'whole'">{{ outsourceSideText(o) }}</color-tag></td>
                        <td class="app-table-detail__center">{{ o.backDate || '—' }}</td>
                        <td class="app-table-detail__ellipsis" :title="o.processorName || ''">
                          <color-tag v-if="o.processorName" :seed="o.processorName">{{ o.processorName }}</color-tag>
                          <span v-else>—</span>
                        </td>
                        <td class="app-table-detail__center">{{ dictLabel(surfaceDict, o.surfaceType) }}</td>
                        <td v-if="colorEnabled" class="app-table-detail__center">{{ o.color || '—' }}</td>
                        <td class="app-table-detail__center">{{ o.returnWeight || '—' }}</td>
                        <td class="app-table-detail__center">{{ o.unitWeight || '—' }}</td>
                        <td class="app-table-detail__center">{{ o.returnQty }}</td>
                        <td class="app-table-detail__center">
                          <color-tag v-if="o.creatorName" :seed="o.creatorName">{{ o.creatorName }}</color-tag>
                          <span v-else>—</span>
                        </td>
                        <td class="app-table-detail__ellipsis" :title="o.remark || ''">{{ o.remark || '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-else class="app-table-detail__empty">该产品下各部件组均无外发回厂记录（不需要表面处理，或尚未回厂）</div>
                </div>

                <div class="app-table-detail__section">
                  <div class="app-table-detail__title">装配批次</div>
                  <table v-if="detailCache[row.orderProductId].assembly.length" class="app-table-detail__table">
                    <thead>
                      <tr><th>#</th><th>边别</th><th>装配车间</th><th>计划开始</th><th>计划完成</th><th>实际完成</th><th>数量(支)</th><th>状态</th><th>备注</th></tr>
                    </thead>
                    <tbody>
                      <tr v-for="(a, i) in detailCache[row.orderProductId].assembly" :key="a.id">
                        <td class="app-table-detail__center">{{ i + 1 }}</td>
                        <td class="app-table-detail__center">
                          <color-tag v-if="a.side" :seed="a.side">{{ sideLabel(a.side) || '—' }}</color-tag>
                          <span v-else>—</span>
                        </td>
                        <td class="app-table-detail__center">
                          <color-tag v-if="a.workshop" :seed="a.workshop">{{ dictLabel(workshopDict, a.workshop) }}</color-tag>
                          <span v-else>—</span>
                        </td>
                        <td class="app-table-detail__center">{{ a.planStartDate || '—' }}</td>
                        <td class="app-table-detail__center">{{ a.planDate || '—' }}</td>
                        <td class="app-table-detail__center">{{ a.actualDate || '—' }}</td>
                        <td class="app-table-detail__center">{{ a.qty }}</td>
                        <td class="app-table-detail__center">
                          <el-tag size="small" :type="a.completed ? 'success' : 'info'">
                            {{ a.completed ? '已完成' : '计划中' }}
                          </el-tag>
                        </td>
                        <td class="app-table-detail__ellipsis" :title="a.remark || ''">{{ a.remark || '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div v-else class="app-table-detail__empty">尚未录入装配批次</div>
                </div>
              </template>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="orderDate" sortable="custom" label="下单日期" width="88" align="center">
          <template #default="{ row }">{{ dateText(row.orderDate) }}</template>
        </el-table-column>
        <el-table-column label="跟单员" width="64" align="center">
          <template #default="{ row }">
            <color-tag v-if="row.merchandiser" :seed="row.merchandiser">{{ row.merchandiser }}</color-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column :label="customerNameHidden ? '客户代码' : '客户'" prop="customerName" min-width="76" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ displayCustomer(row) || '—' }}</template>
        </el-table-column>
        <el-table-column prop="productionNo" label="生产单号" width="88" show-overflow-tooltip>
          <template #default="{ row }">
            <span
              v-if="row.productionNo || row.orderNo"
              class="ledger-order-number"
              @dblclick.stop.prevent="copyOrderNumber($event, row.productionNo || row.orderNo)"
            >
              <router-link
                v-if="canViewOrders && row.orderId"
                class="ledger-order-link"
                :to="{ name: 'OrderForm', query: { id: row.orderId, mode: 'view' } }"
                target="_blank"
                rel="noopener"
                @click.stop="scheduleOrderDetail"
              >{{ row.productionNo || row.orderNo }}</router-link>
              <template v-else>{{ row.productionNo || row.orderNo }}</template>
            </span>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="产品代码" prop="itemNo" width="82" show-overflow-tooltip>
          <template #default="{ row }">{{ row.itemNo || row.materialCode || '—' }}</template>
        </el-table-column>
        <el-table-column label="产品名称" prop="productName" min-width="104" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.productName || row.productModel || '—' }}</template>
        </el-table-column>
        <el-table-column label="轨道节数" prop="railSection" width="80" align="center" show-overflow-tooltip>
          <template #default="{ row }">{{ railSectionLabel(row.railSection) || '—' }}</template>
        </el-table-column>
        <el-table-column label="产品部件" width="82" show-overflow-tooltip>
          <template #default="{ row }">{{ groupTypesText(row) }}</template>
        </el-table-column>
        <el-table-column label="料厚" prop="materialThickness" width="88" align="center" show-overflow-tooltip>
          <template #default="{ row }">{{ row.materialThickness || '—' }}</template>
        </el-table-column>
        <el-table-column label="边别" prop="productSide" width="80" align="center">
          <template #default="{ row }">{{ row.socket ? labelOf(PRODUCT_SIDE_OPTIONS, row.productSide) : '—' }}</template>
        </el-table-column>
        <el-table-column label="产品类型" prop="productType" width="88" align="center" show-overflow-tooltip>
          <template #default="{ row }">{{ formatProductTypes(row.productType) || '—' }}</template>
        </el-table-column>
        <el-table-column prop="dimensionMm" :label="dimColLabel" width="64" align="center">
          <template #default="{ row }">{{ dimText(row.dimensionMm) }}</template>
        </el-table-column>
        <el-table-column label="表面处理" width="68" align="center">
          <template #default="{ row }">
            <color-tag v-if="row.surfaceType" :seed="row.surfaceType">{{ dictLabel(surfaceDict, row.surfaceType) }}</color-tag>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column prop="orderQty" :label="LEDGER_QUANTITY_HEADERS.orderQty" width="72" align="center">
          <template #default="{ row }">{{ row.orderQty }}{{ ledgerOrderUnitLabel(row.unit) }}</template>
        </el-table-column>
        <el-table-column prop="deliveryDate" sortable="custom" label="订单交期" width="88" align="center">
          <template #default="{ row }">
            <span :class="{ 'num-overdue': row.overdue }">{{ dateText(row.deliveryDate) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="returnedQty" :label="LEDGER_QUANTITY_HEADERS.returnedQty" width="88" align="center">
          <template #default="{ row }">
            <span v-if="row.outsourceOwed == null" class="num-na">—</span>
            <span v-else :title="`外发欠数：${row.outsourceOwed} 支`">{{ row.returnedQty }}</span>
          </template>
        </el-table-column>

        <el-table-column label="组装" align="center">
          <el-table-column label="车间" width="62" align="center">
            <template #default="{ row }">
              <color-tag v-if="row.assemblyWorkshops?.length" :seed="row.assemblyWorkshops.join(',')">
                {{ dictLabels(workshopDict, row.assemblyWorkshops) }}
              </color-tag>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column prop="assembledQty" :label="LEDGER_QUANTITY_HEADERS.assembledQty" width="68" align="center">
            <template #default="{ row }">
              <span
                :class="{ 'num-ok': row.assemblyPendingQty <= 0 }"
                :title="row.lastAssemblyCompletedDate ? `最近实际完成：${row.lastAssemblyCompletedDate}` : ''"
              >{{ row.assembledQty }}</span>
            </template>
          </el-table-column>
          <el-table-column label="预计完成时间" width="90" align="center">
            <template #header>
              <span class="time-header">
                预计完成时间
                <el-tooltip content="显示最早一批未完成装配的计划完成日期；实际完成日期可在展开行查看。" placement="top">
                  <sup class="time-header__help" aria-label="预计完成时间说明">?</sup>
                </el-tooltip>
              </span>
            </template>
            <template #default="{ row }">{{ dateText(row.nextAssemblyPlanDate) }}</template>
          </el-table-column>
        </el-table-column>

        <el-table-column prop="qtyPcs" :label="LEDGER_QUANTITY_HEADERS.qtyPcs" width="68" align="center" class-name="col-key">
          <template #default="{ row }">{{ row.qtyPcs }}</template>
        </el-table-column>

        <el-table-column label="成品仓库进销存" align="center">
          <el-table-column prop="inQty" :label="LEDGER_QUANTITY_HEADERS.inQty" width="80" align="center" class-name="col-key">
            <template #default="{ row }"><span class="num-ok">{{ row.inQty }}</span></template>
          </el-table-column>
          <el-table-column label="入库时间" width="82" align="center">
            <template #default="{ row }">{{ dateText(row.lastInboundDate) }}</template>
          </el-table-column>
          <el-table-column prop="productionOwed" :label="LEDGER_QUANTITY_HEADERS.productionOwed" width="80" align="center" class-name="col-key">
            <template #default="{ row }">
              <span :class="owedClass(row.productionOwed)">{{ row.productionOwed }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="outQty" :label="LEDGER_QUANTITY_HEADERS.outQty" width="80" align="center" class-name="col-key">
            <template #default="{ row }">{{ row.outQty }}</template>
          </el-table-column>
          <el-table-column label="出货时间" width="86" align="center">
            <template #header>
              <span class="time-header">
                出货时间
                <el-tooltip content="只显示最近一次已确认销售出库日期。" placement="top">
                  <sup class="time-header__help" aria-label="出货时间说明">?</sup>
                </el-tooltip>
              </span>
            </template>
            <template #default="{ row }">{{ dateText(row.lastOutboundDate) }}</template>
          </el-table-column>
          <el-table-column prop="deliveryOwed" :label="LEDGER_QUANTITY_HEADERS.deliveryOwed" width="80" align="center" class-name="col-key">
            <template #default="{ row }">
              <span :class="owedClass(row.deliveryOwed)">{{ row.deliveryOwed }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="stockQty" :label="LEDGER_QUANTITY_HEADERS.stockQty" width="80" align="center" class-name="col-key">
            <template #default="{ row }"><span class="num-info">{{ row.stockQty }}</span></template>
          </el-table-column>
        </el-table-column>
        <el-table-column label="状态" width="68" align="center" fixed="right">
          <template #default="{ row }">
            <el-tag v-if="row.overdue" size="small" type="danger">逾期</el-tag>
            <el-tag v-else-if="row.deliveryOwed <= 0" size="small" type="success">已交清</el-tag>
            <el-tag v-else size="small" type="warning">跟进中</el-tag>
          </template>
        </el-table-column>
      </app-table>
      <app-pagination class="pager" :total="total" :page-sizes="[15, 20, 50, 100]" v-model:page="query.page" v-model:size="query.pageSize" @change="loadFromTop" />
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';
import { computed, nextTick, onBeforeUnmount, onDeactivated, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import {
  Search,
  Download,
  Document,
  Goods,
  CircleCheckFilled,
  Box,
  Tools,
  Van,
  InfoFilled,
} from '@element-plus/icons-vue';
import {
  getLedger,
  getLedgerRowDetail,
  exportLedger,
  type LedgerRow,
  type LedgerRowDetail,
  type LedgerSummary,
} from '@/api/ledger';
import { LEDGER_QUANTITY_HEADERS, formatProductTypes, ledgerOrderUnitLabel, type LedgerSortField, type LedgerSortOrder } from '@hb-oms/shared';
import { useExcelExport } from '@/composables/useExcelExport';
import { useDebouncedSearch } from '@/composables/useDebouncedSearch';
import { useTableViewport } from '@/composables/useTableViewport';
import {
  PRODUCT_SIDE_OPTIONS,
  PRODUCT_TYPE_OPTIONS,
  DIMENSION_UNIT,
  FINISHED_BIZ_TYPE_OPTIONS,
  sideLabel,
  partGroupLabel,
  railSectionLabel,
  parseProductTypes,
  labelOf,
} from '@/constants/dict';
import { loadDict } from '@/composables/useDict';
import { useFeatureFlags } from '@/composables/useFeatureFlags';
import { useDimensionView } from '@/composables/useDimensionView';
import AppTable from '@/components/AppTable.vue';
import AppPagination from '@/components/AppPagination.vue';
import AppStatCard from '@/components/AppStatCard.vue';
import FilterMoreToggle from '@/components/FilterMoreToggle.vue';
import ColorTag from '@/components/ColorTag.vue';
import { useUserStore } from '@/stores/user';
import { copyText } from '@/utils/clipboard';
import { businessToday } from '@/utils/date';
import { useDefaultDateRange } from '@/composables/useDefaultDateRange';

const { displayCustomer, customerNameHidden } = useCustomerDisplay();

/** 「颜色」字段全局开关（系统配置 → 业务字段） */
const { colorEnabled } = useFeatureFlags();
const { defaultDeliveryDateRange } = useDefaultDateRange();

/**
 * 规格查看单位：初值取系统配置的「默认规格单位」，用户可临时切换（不改库）。
 * 逻辑与首页、订单列表共用同一个 composable。
 */
const { viewUnit: dimViewUnit, colLabel: dimColLabel, text: dimText } = useDimensionView();

const router = useRouter();
const route = useRoute();
const ledgerRouteName = route.name;
const userStore = useUserStore();
const canViewOrders = computed(() => userStore.hasPermission('order'));
const loading = ref(false);
const { table, getTable, loadFromTop } = useTableViewport(load);
const resettingSort = ref(false);
const list = ref<LedgerRow[]>([]);
const total = ref(0);
const summary = ref<LedgerSummary>({
  rows: 0, totalQty: 0, totalIn: 0, totalOut: 0,
  totalStock: 0, totalProductionOwed: 0, totalDeliveryOwed: 0,
});
function defaultLedgerFilters() {
  return {
    page: 1,
    sortBy: 'orderDate' as LedgerSortField | undefined,
    sortOrder: 'desc' as LedgerSortOrder | undefined,
    keyword: '',
    salesman: '',
    merchandiser: '',
    surfaceType: undefined as string | undefined,
    assemblyWorkshop: undefined as string | undefined,
    productType: undefined as string | undefined,
    onlyOwed: false,
    onlyOverdue: false,
    hasFinishedInbound: false,
    hasFinishedOutbound: false,
  };
}
const defaultPageSize = 15;
const query = reactive({ ...defaultLedgerFilters(), pageSize: defaultPageSize });
const focusedProductId = computed(() => {
  const id = Number(route.query.orderProductId);
  return Number.isInteger(id) && id > 0 ? id : undefined;
});
const ledgerContext = computed(() => route.name === ledgerRouteName ? focusedProductId.value ?? null : undefined);
let loadRequestId = 0;

/**
 * 台账默认看近期历史至未来半年：例如 2026-10-24 → 2026-05-01 ~ 2027-04-24。
 * 从首页精确定位产品时不叠加默认区间，避免较早的逾期记录被日期条件挡掉。
 */
const deliveryRange = ref<[string, string] | null>(defaultDeliveryDateRange());

/** 查询条件「更多」折叠区：默认收起；收起时按钮上显示折叠区里生效的条件个数 */
const showMoreFilters = ref(false);
let normalView: { query: typeof query; deliveryRange: typeof deliveryRange.value; showMore: boolean } | null = null;
const moreFilterCount = computed(
  () =>
    [query.salesman, query.merchandiser, query.surfaceType, query.assemblyWorkshop, query.productType]
      .filter((v) => v != null && String(v).trim() !== '').length,
);

const surfaceDict = ref<Array<{ label: string; value: string }>>([]);
const workshopDict = ref<Array<{ label: string; value: string }>>([]);
loadDict('surface_type').then((rows: any[]) => {
  surfaceDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});
loadDict('assembly_workshop').then((rows: any[]) => {
  workshopDict.value = rows.map((r) => ({ label: r.dictLabel, value: r.dictValue }));
});

async function load() {
  const requestId = ++loadRequestId;
  const context = ledgerContext.value;
  loading.value = true;
  try {
    const filters = ledgerFilters();
    const focusedProductId = filters.orderProductId;
    const res = await getLedger({
      ...filters,
      page: query.page,
      pageSize: query.pageSize,
    });
    if (requestId !== loadRequestId || context !== ledgerContext.value) return;
    list.value = res.list;
    total.value = res.total;
    summary.value = res.summary;
    // 换页/换筛选后旧明细已无意义，清空避免展开时闪出上一页的数据
    detailCache.value = {};
    // 从首页待办列表进入时，精确定位并展开该产品行；展开事件会继续加载三条流水。
    if (focusedProductId) {
      const focusedRow = list.value.find((row) => row.orderProductId === focusedProductId);
      if (focusedRow) {
        await nextTick();
        if (requestId !== loadRequestId || context !== ledgerContext.value) return;
        const currentTable = getTable();
        currentTable?.setScrollTop(0);
        currentTable?.toggleRowExpansion(focusedRow, true);
      }
    }
  } finally {
    if (requestId === loadRequestId) loading.value = false;
  }
}
function onSortChange({ prop, order }: { prop?: string; order: 'ascending' | 'descending' | null }) {
  if (resettingSort.value) return;
  const isDateSortField = prop === 'orderDate' || prop === 'deliveryDate';
  query.sortBy = order && isDateSortField ? prop : undefined;
  query.sortOrder = order ? (order === 'ascending' ? 'asc' : 'desc') : undefined;
  reload();
}

function reload() {
  query.page = 1;
  loadFromTop();
}
const {
  schedule: scheduleKeywordSearch,
  flush: runKeywordSearch,
  cancel: cancelKeywordSearch,
} = useDebouncedSearch(reload);

/** 清空页面筛选及首页跳转带入的产品定位条件，恢复默认历史半年至未来半年的台账列表。 */
async function resetFilters() {
  cancelKeywordSearch();
  const wasFocused = focusedProductId.value !== undefined;
  Object.assign(query, defaultLedgerFilters(), { pageSize: normalView?.query.pageSize ?? query.pageSize });
  normalView = null;
  deliveryRange.value = defaultDeliveryDateRange();
  showMoreFilters.value = false;

  await syncTableSort();

  if (route.query.orderProductId != null) {
    const routeQuery = { ...route.query };
    delete routeQuery.orderProductId;
    await router.replace({ path: route.path, query: routeQuery });
    if (wasFocused) return; // 切回普通列表时由路由监听刷新。
  }
  await loadFromTop();
}

/** 查询排序与表头箭头同步；程序刷新表头时保留当前页。 */
async function syncTableSort() {
  resettingSort.value = true;
  try {
    const currentTable = getTable();
    if (query.sortBy && query.sortOrder) {
      currentTable?.sort(query.sortBy, query.sortOrder === 'asc' ? 'ascending' : 'descending');
    } else {
      currentTable?.clearSort();
    }
    await nextTick();
  } finally {
    resettingSort.value = false;
  }
}

/* ===== 行内展开：按需加载该产品行的三条流水 =====
 * 部件组明细（组类型/图号/版本/料厚/外发回货）已随主行返回，展开即可见，无需再请求；
 * 逐笔流水才走这个接口——一页十几行全查三张流水表太重。 */
const detailCache = ref<Record<number, LedgerRowDetail>>({});
const detailLoadingId = ref<number | null>(null);

/** AppTable 是手风琴模式，展开事件的第二参是当前展开行数组 */
async function onExpandChange(row: LedgerRow, expanded: unknown) {
  const isOpen = Array.isArray(expanded)
    ? expanded.some((r: any) => r?.orderProductId === row.orderProductId)
    : !!expanded;
  if (!isOpen || detailCache.value[row.orderProductId]) return;
  detailLoadingId.value = row.orderProductId;
  try {
    detailCache.value[row.orderProductId] = await getLedgerRowDetail(row.orderProductId);
  } finally {
    detailLoadingId.value = null;
  }
}

/* 注：主行升到产品级后一行即一个产品，原先「相邻同产品行跨行合并」的
 * span-method 已无用武之地，随之整段删除。 */

/* ===== 导出 Excel ===== */
const { exporting, exportWithConfirm } = useExcelExport();

/** 列表、导出预检与实际导出共用筛选和排序条件。 */
function ledgerFilters() {
  return {
    orderProductId: focusedProductId.value,
    sortBy: query.sortBy,
    sortOrder: query.sortOrder,
    keyword: query.keyword || undefined,
    salesman: query.salesman || undefined,
    merchandiser: query.merchandiser || undefined,
    surfaceType: query.surfaceType,
    assemblyWorkshop: query.assemblyWorkshop,
    productType: query.productType,
    onlyOwed: query.onlyOwed,
    onlyOverdue: query.onlyOverdue,
    hasFinishedInbound: query.hasFinishedInbound,
    hasFinishedOutbound: query.hasFinishedOutbound,
    deliveryFrom: deliveryRange.value?.[0],
    deliveryTo: deliveryRange.value?.[1],
  };
}

function onExport() {
  const filters = ledgerFilters();
  const dimensionViewUnit = dimViewUnit.value;
  return exportWithConfirm({
    name: '台账',
    // 筛选条件改了但没点「查询」时，页面 total 还是上一次的。
    getCount: async () => (await getLedger({ ...filters, page: 1, pageSize: 1 })).total,
    run: async () => {
      const blob = await exportLedger({ ...filters, dimensionViewUnit });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `订单跟踪台账_${businessToday()}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    },
  });
}

// 首页单行定位使用独立的查询条件，返回普通台账时恢复原有筛选和分页。
watch(ledgerContext, async (context) => {
  if (context === undefined) return;
  if (context !== null || normalView) {
    cancelKeywordSearch();
    if (context !== null) {
      normalView ??= { query: { ...query }, deliveryRange: deliveryRange.value, showMore: showMoreFilters.value };
      Object.assign(query, defaultLedgerFilters(), { pageSize: defaultPageSize });
      deliveryRange.value = null;
      showMoreFilters.value = false;
    } else if (normalView) {
      Object.assign(query, normalView.query);
      deliveryRange.value = normalView.deliveryRange;
      showMoreFilters.value = normalView.showMore;
      normalView = null;
    }
    await syncTableSort();
  }
  if (context === ledgerContext.value) await load();
}, { immediate: true });

/* 生产单号：等待双击时不立刻导航。键盘和带修饰键的点击继续使用链接原生行为。 */
const orderLinkTimers = new Map<HTMLAnchorElement, number>();

function cancelOrderDetail(link: HTMLAnchorElement | null) {
  if (!link) return;
  const timer = orderLinkTimers.get(link);
  if (timer !== undefined) window.clearTimeout(timer);
  orderLinkTimers.delete(link);
}

function scheduleOrderDetail(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.detail === 0 ||
      event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = event.currentTarget;
  if (!(link instanceof HTMLAnchorElement)) return;

  event.preventDefault();
  cancelOrderDetail(link);
  if (event.detail > 1) return;

  const href = link.href;
  const timer = window.setTimeout(() => {
    orderLinkTimers.delete(link);
    if (link.isConnected && link.href === href) window.open(href, '_blank', 'noopener');
  }, 500);
  orderLinkTimers.set(link, timer);
}

async function copyOrderNumber(event: MouseEvent, orderNumber: string) {
  const cell = event.currentTarget as HTMLElement;
  cancelOrderDetail(cell.querySelector('a'));
  try {
    await copyText(orderNumber);
    ElMessage.success('已复制单号');
  } catch {
    ElMessage.warning('无法访问剪贴板，请手动选中单号复制');
  }
}

function cancelOrderLinks() {
  orderLinkTimers.forEach((timer) => window.clearTimeout(timer));
  orderLinkTimers.clear();
}
onDeactivated(cancelOrderLinks);
onBeforeUnmount(cancelOrderLinks);

/* ===== 展示辅助 ===== */
/** 多值字典展示：数组逐个转中文标签后并列（无值显示 —） */
function dictLabels(opts: Array<{ label: string; value: string }>, vs: string[] | null | undefined): string {
  if (!vs?.length) return '—';
  return vs.map((v) => opts.find((o) => o.value === v)?.label ?? v).join('/');
}
/** 主行的部件组一览：按组序并列（明细在展开行里） */
function groupTypesText(row: LedgerRow): string {
  const vs = (row.partGroups ?? []).map((g) => partGroupLabel(g.groupType) || '').filter(Boolean);
  return vs.length ? vs.join('/') : '—';
}
function outsourceSideText(row: { side: string; legacyUnassigned?: boolean }): string {
  return row.legacyUnassigned ? '历史未分边' : (sideLabel(row.side) || '通用');
}
function dictLabel(opts: Array<{ label: string; value: string }>, v: string | null): string {
  if (!v) return '—';
  return opts.find((o) => o.value === v)?.label ?? v;
}
function dateText(v: string | null): string {
  return v ? String(v).slice(0, 10) : '—';
}
/** 欠数为负 = 超产/超发，正常显示负数并高亮，不截断为 0（§5.1） */
function owedClass(v: number): string {
  if (v < 0) return 'num-over';
  if (v === 0) return 'num-ok';
  return 'num-owed';
}

</script>

<script lang="ts">
export default { name: 'OrderLedger' };
</script>

<style scoped lang="scss">
.pager { margin-top: 12px; }
.ledger-checks {
  :deep(.el-form-item__content) { gap: 14px; }
  :deep(.el-checkbox) { margin-right: 0; }
}
.tip-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  margin-bottom: 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  b { color: var(--el-text-color-primary); }
  &__left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  &__right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }
}
.dim-unit-label {
  color: var(--el-text-color-regular);
  white-space: nowrap;
}
/* 台账字段多，主表统一收紧左右内边距；自由文本列仍保留溢出提示。 */
:deep(.ledger-table .el-table__cell .cell) { padding: 0 6px; }
.ledger-order-number { display: block; }
.ledger-order-link {
  color: #2c67c5;
  text-decoration: none;
}
/* 四数列加浅底，从一堆属性列里凸显出来 */
:deep(.col-key) { background: var(--el-fill-color-light); }
/* 多级表头第二行信息密度较高：弱化字重并缩小一档，一级分组标题仍保持全局加粗。 */
:deep(.el-table__header thead tr:nth-child(2) th.el-table__cell .cell) {
  font-size: var(--hb-font-size-xs);
  font-weight: 400;
}
.time-header {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 2px;
  max-width: 100%;
  white-space: normal;

  &__help {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    margin-top: -8px;
    border: 1px solid var(--el-color-primary);
    border-radius: 50%;
    color: var(--el-color-primary);
    font-size: 9px;
    font-weight: 600;
    line-height: 1;
    cursor: help;
  }
}
.num-ok { color: var(--el-color-success); font-weight: 600; }
.num-info { color: var(--el-color-primary); font-weight: 600; }
.num-owed { color: var(--el-color-warning); font-weight: 600; }
.num-over { color: var(--el-color-danger); font-weight: 600; }
/* 不适用（如不需要表面处理的产品没有外发欠数），与「0」在视觉上区分开 */
.num-na { color: var(--el-text-color-placeholder); }
.num-overdue { color: var(--el-color-danger); font-weight: 600; }

:deep(.el-table td.el-table__cell) { vertical-align: middle; }
</style>
