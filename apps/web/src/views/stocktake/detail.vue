<template>
  <div class="page stocktake-detail" v-loading="loading">
    <el-card class="detail-summary" shadow="never">
      <header class="detail-header">
        <div class="detail-title">
          <el-button size="small" :icon="Back" @click="goBack">返回列表</el-button>
          <h1>{{ task?.docNo ?? '盘点单详情' }}</h1>
          <el-tag v-if="task" :type="stateTone[task.state]">{{ STOCKTAKE_STATE_LABEL[task.state] }}</el-tag>
        </div>
        <StocktakeHelpButton v-if="task" :section="helpSectionByState[task.state]" />
      </header>

      <template v-if="task">
        <dl class="detail-fields">
          <div><dt>台账：</dt><dd>{{ STOCKTAKE_LEDGER_LABEL[task.ledger] }}</dd></div>
          <div><dt>范围：</dt><dd>{{ task.shutdownId ? `停产全盘（批次 ${task.shutdownId}）` : task.fullScope ? '全盘' : '抽盘' }}</dd></div>
          <div v-if="task.policy"><dt>盘中收发：</dt><dd>{{ STOCKTAKE_POLICY_LABEL[task.policy] }}</dd></div>
          <div><dt>建单时间：</dt><dd class="detail-time">{{ clock(task.createdAt) }}</dd></div>
          <div v-if="task.cutoffAt"><dt>{{ STOCKTAKE_CUTOFF_LABEL }}：</dt><dd class="detail-time">{{ clock(task.cutoffAt) }}</dd></div>
          <div v-if="task.shutdown?.resumedAt"><dt>复工：</dt><dd>{{ clock(task.shutdown.resumedAt) }} {{ task.shutdown.resumedByName }}</dd></div>
          <div v-if="task.shutdown?.closedAt"><dt>结案：</dt><dd>{{ clock(task.shutdown.closedAt) }} {{ task.shutdown.closedByName }}</dd></div>
          <div><dt>创建人：</dt><dd>{{ task.creatorName || '—' }}</dd></div>
          <div v-if="task.postedAt"><dt>库存调整时间：</dt><dd class="detail-time">{{ clock(task.postedAt) }}</dd></div>
          <div v-if="task.remark"><dt>备注：</dt><dd>{{ task.remark }}</dd></div>
        </dl>
        <p v-if="task.shutdown?.resumedAt && (task.state === 'count' || task.state === 'review')" class="draft-note">
          已复工，盘点差额待确认。补录请填写现场实盘时间。复工后重新清点的数量按实际收发流水折算，确认后仅将差额计入当前库存。
        </p>
        <p v-if="task.state === 'draft' && canManage" class="draft-note">
          {{ task.fullScope ? '开始盘点后，系统会记录该台账有结存的库存行，供实盘对账。' : '开始盘点前，先选定要清点的库存行。' }}
        </p>

        <div class="detail-actions">
          <div class="detail-action-group">
            <el-button v-if="task.state === 'draft'" type="primary" :icon="VideoPlay" v-permission="'stocktake:manage'" @click="prepareStart">开始盘点</el-button>
            <el-button v-if="task.state === 'count' && task.ledger === 'finished'" :icon="DocumentAdd" v-permission="'stocktake:count'" @click="openFound">登记账外成品</el-button>
            <el-dropdown v-if="canAssociateFound" trigger="click" @command="openRegister">
              <el-button :icon="Link">关联成品<el-icon class="el-icon--right"><ArrowDown /></el-icon></el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="pending" :icon="FolderOpened">待归属成品</el-dropdown-item>
                  <el-dropdown-item command="unassigned" :icon="Box">无订单成品库存</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            <el-button v-if="task.state === 'review'" type="primary" :icon="View" v-permission="'stocktake:post'" @click="showPreview">预览库存调整</el-button>
            <el-button v-if="task.state === 'count' || task.state === 'review'" :icon="Printer" v-permission="'stocktake:export'"
              :disabled="exporting || !task.rows.length" @click="downloadFieldSheet(task)">下载现场盘点清单</el-button>
            <el-button v-if="task.state === 'count' || task.state === 'review'" :icon="Upload" v-permission="task.state === 'count' ? 'stocktake:count' : 'stocktake:recount'" @click="openImport">导入{{ task.state === 'count' ? '初盘' : '复盘' }}</el-button>
            <el-button v-if="task.state === 'posted'" :icon="RefreshLeft" v-permission="'stocktake:reverse'" :disabled="!selectedReversals.length"
              @click="reverseLines(selectedReversals)">冲销选中行{{ selectedReversals.length ? `（${selectedReversals.length}）` : '' }}</el-button>
            <el-button v-if="task.rows.length" :icon="Download" v-permission="'stocktake:export'" :loading="exporting" @click="exportTask(task.id)">{{ task.state === 'count' ? '下载初盘记录' : '导出盘点结果' }}</el-button>
            <template v-if="userStore.hasPermission('stocktake:export')">
              <StocktakeDifferenceDownload v-for="(_, layout) in STOCKTAKE_DIFFERENCE_REPORTS" :key="layout"
                :layout="layout" :id="task.id" :state="task.state" :total="differenceCount" :disabled="exporting" />
            </template>
          </div>
          <div v-if="canManage || task.state === 'count'" class="detail-action-group detail-action-group-end">
            <el-button v-if="canManage && task.state !== 'posted' && task.state !== 'cancelled'" :icon="CircleClose" @click="cancelTask(task)">取消盘点</el-button>
            <el-button v-if="canDeleteTask(task)" type="danger" plain :icon="Delete" :loading="busy"
              @click="deleteTask(task)">{{ task.state === 'draft' ? '删除草稿' : '删除盘点单' }}</el-button>
            <el-button v-if="task.state === 'count'" type="primary" :icon="DocumentChecked" v-permission="'stocktake:count'"
              :disabled="!!refreshPendingRows.length || busy" @click="submitInitial">提交初盘</el-button>
          </div>
        </div>
      </template>
      <el-empty v-else-if="loadFailed" description="未能加载盘点单" :image-size="72">
        <el-button :icon="Refresh" @click="loadTask">重新加载</el-button>
      </el-empty>
    </el-card>

    <el-card v-if="task && task.state !== 'draft' && (task.rows.length || task.cutoffAt)" class="detail-lines" shadow="never">
      <div class="detail-section-heading">
        <h2>盘点明细</h2>
        <div class="detail-progress">
          <el-checkbox v-if="refreshPendingRows.length" v-model="onlyNeedsRefresh" @change="linePage = 1">
            只看待重新取数（{{ refreshPendingRows.length }}）
          </el-checkbox>
          <el-progress v-if="task.rows.length" :percentage="countedPercent" :stroke-width="5" :show-text="false" aria-label="初盘进度" />
          <span>已盘 <b>{{ countedRows }}</b> / {{ task.rows.length }} 行</span>
        </div>
      </div>
      <AppTable ref="detailTable" :data="visibleLines" row-key="id" border :serial-width="48" max-height="65vh"
        :page="linePage" :page-size="linePageSize" empty-text="当前盘点范围暂无库存明细" @selection-change="selectReversals">
        <el-table-column v-if="task.state === 'posted'" type="selection" :fixed="isMobile ? false : 'left'"
          :selectable="reversible" reserve-selection width="42" />
        <el-table-column type="expand" width="36" :fixed="isMobile ? false : 'left'">
          <template #default="{ row }">
            <div class="stocktake-expand">
              <div v-for="entry in [...row.initialCounts, ...row.recounts]" :key="entry.id" class="count-entry">
                <span>{{ entry.stage === 'initial' ? '初盘' : '复盘' }}</span><span>{{ entry.location }}</span>
                <span>{{ entry.qty }} {{ unitOf(row.unit) }}</span><span>{{ entry.operatorName }}</span><span>{{ clock(entry.countedAt) }}</span>
              </div>
              <div v-for="event in row.movements" :key="`movement:${event.id}`" class="count-entry">
                <span>期间变动</span><span>{{ event.sourceRef }}</span>
                <span>账面 {{ event.bookDelta }} · 实物 {{ event.physicalDelta }} {{ unitOf(row.unit) }}</span>
                <span v-if="event.occurredAt">发生 {{ clock(event.occurredAt) }}</span><span>入账 {{ clock(event.postedAt) }}</span>
              </div>
              <div v-for="entry in row.postings" :key="entry.id" class="count-entry">
                <span>{{ postingLabel[entry.action as StocktakePosting['action']] }}</span><span>{{ entry.sourceRef }}</span>
                <span>{{ entry.delta }} {{ unitOf(row.unit) }}</span><span>{{ entry.postingDate }}</span>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="产品代码" width="164" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source.itemNo || '—' }}</template>
        </el-table-column>
        <el-table-column label="产品名称 / 部件" width="144" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source.productName || partName(row.source.partType) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task.ledger === 'dull'" label="产品部件" width="92" show-overflow-tooltip>
          <template #default="{ row }">{{ dullStockProductPartLabel(row.source.productPart) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.productionNo" label="生产单号" width="126" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ productionNoOf(row.source) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.orderNo" label="订单号" width="126" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source.orderNo || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.customer" :label="customerColumnLabel" min-width="110"
          class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ displayCustomer(row.source) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.batchNo" label="批次" width="100" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source.batchNo || '—' }}</template>
        </el-table-column>
        <el-table-column label="边别" width="50">
          <template #default="{ row }">{{ sideLabel(row.source.side) || '—' }}</template>
        </el-table-column>
        <el-table-column :label="dimensionLabel" width="94" show-overflow-tooltip>
          <template #header><AppDimensionToggle :label="dimensionLabel" @toggle="toggleDimensionUnit" /></template>
          <template #default="{ row }">{{ dimensionText(row.source.dimensionMm || null) }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.materialThickness" label="料厚" width="86" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source.materialThickness || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.railSection" label="节数" width="64" show-overflow-tooltip>
          <template #default="{ row }">{{ railSectionLabel(row.source.railSection) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.productType" label="产品类型" min-width="106" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ formatProductTypes(row.source.productType) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="sourceColumns.source" label="来源" min-width="112" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.source.source || '—' }}</template>
        </el-table-column>
        <el-table-column label="单位" width="48"><template #default="{ row }">{{ unitOf(row.unit) }}</template></el-table-column>
        <el-table-column v-if="task.state === 'count'" label="已录实盘数" width="104" show-overflow-tooltip>
          <template #default="{ row }">{{ recordedInitialQty(row) }}</template>
        </el-table-column>
        <el-table-column label="已录位置数" width="96"><template #default="{ row }">{{ row.initialCounts.length }}</template></el-table-column>
        <template v-if="task.state === 'review' || task.state === 'posted'">
          <el-table-column label="账面" width="76" show-overflow-tooltip><template #default="{ row }">{{ row.final?.book ?? row.comparisonBookQty ?? '—' }}</template></el-table-column>
          <el-table-column label="实盘" width="76" show-overflow-tooltip><template #default="{ row }">{{ row.final?.actual ?? '—' }}</template></el-table-column>
          <el-table-column label="差额" width="76" show-overflow-tooltip><template #default="{ row }">{{ row.final?.delta ?? '—' }}</template></el-table-column>
        </template>
        <el-table-column label="状态" width="86" show-overflow-tooltip class-name="line-state" label-class-name="line-state">
          <template #default="{ row }">{{ lineStatus(row) }}</template>
        </el-table-column>
        <el-table-column label="操作" :width="lineActionWidth" :fixed="isMobile ? false : 'right'"
          class-name="line-actions" label-class-name="line-actions">
          <template #default="{ row }">
            <div class="line-action-buttons">
              <el-button v-if="canEditLines" size="small" link type="primary" :icon="EditPen"
                v-permission="'stocktake:count'" :disabled="busy || !canInitial(row)" @click="openCount(row, 'initial')">初盘</el-button>
              <el-button v-if="task.state === 'review'" size="small" link type="primary" :icon="DocumentChecked"
                v-permission="'stocktake:recount'" :disabled="busy || !row.needsRecount || needsRefreshBeforeCount(row)"
                @click="openCount(row, 'recount')">复盘</el-button>
              <el-button v-if="task.state === 'review' && (userStore.hasPermission('stocktake:recount') || userStore.hasPermission('stocktake:post'))"
                size="small" link :icon="Operation" :disabled="busy || !row.needsRecount"
                @click="openReason(row)">差异处理</el-button>
              <el-button v-if="canRefreshLines" size="small" link :icon="Refresh"
                v-permission="'stocktake:manage'" :disabled="busy || !lineNeedsRefresh(row)"
                @click="perform(() => refreshStocktakeLine(task!.id, row.id))">重新取数</el-button>
              <el-button size="small" link :icon="Tickets" @click="openHistory(row)">记录</el-button>
              <el-button v-if="task.state === 'posted'" size="small" link type="danger" :icon="RefreshLeft"
                v-permission="'stocktake:reverse'" :disabled="busy || !reversible(row)" @click="reverseLine(row)">冲销</el-button>
            </div>
          </template>
        </el-table-column>
      </AppTable>
      <AppPagination v-model:page="linePage" v-model:size="linePageSize" :total="lineTotal" />
    </el-card>

    <el-dialog v-model="scopeVisible" class="stocktake-scope-dialog" title="选择抽盘范围"
      width="min(940px, 94vw)" append-to-body @close="cancelScopeQueries">
      <template #header="{ titleId, titleClass }">
        <div class="scope-heading">
          <el-icon class="scope-heading-icon" aria-hidden="true"><Box /></el-icon>
          <h2 :id="titleId" :class="titleClass">选择抽盘范围</h2>
          <el-tag v-if="task" size="small" type="info" effect="plain">{{ STOCKTAKE_LEDGER_LABEL[task.ledger] }}</el-tag>
        </div>
      </template>
      <el-form :inline="!isMobile" :label-position="isMobile ? 'top' : 'left'" size="small" label-width="68px"
        class="scope-filters" @submit.prevent="searchScope">
        <el-form-item label="产品代码">
          <el-input v-model="scopeFilters.keyword" class="scope-field-filter" placeholder="输入产品代码" maxlength="128"
            @input="scheduleScopeSearch" />
        </el-form-item>
        <el-form-item v-if="task?.ledger === 'part'" label="部件">
          <el-select v-model="scopeFilters.partType" class="scope-field-filter" clearable placeholder="全部" @change="searchScope">
            <el-option v-for="option in PART_TYPE_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
          </el-select>
        </el-form-item>
        <el-form-item v-else label="产品名称">
          <el-input v-model="scopeFilters.productName" class="scope-field-filter" placeholder="输入产品名称" maxlength="128"
            @input="scheduleScopeSearch" />
        </el-form-item>
        <el-form-item v-if="task?.ledger !== 'part'" label="生产单号">
          <el-input v-model="scopeFilters.productionNo" class="scope-field-filter" placeholder="输入生产单号" maxlength="64"
            @input="scheduleScopeSearch" />
        </el-form-item>
        <el-form-item v-if="scopeShowsOrderNo" label="订单号">
          <el-input v-model="scopeFilters.orderNo" class="scope-field-filter" placeholder="输入订单号" maxlength="64"
            @input="scheduleScopeSearch" />
        </el-form-item>
        <el-form-item v-if="task?.ledger === 'finished'" :label="customerColumnLabel">
          <el-input v-model="scopeFilters[customerNameHidden ? 'customerCode' : 'customerName']" class="scope-field-filter"
            :placeholder="customerNameHidden ? '输入客户代码' : '输入客户名称'" maxlength="128" @input="scheduleScopeSearch" />
        </el-form-item>
        <el-form-item v-if="task?.ledger === 'finished'" label="批次">
          <el-input v-model="scopeFilters.batchNo" class="scope-field-filter" placeholder="输入完整批次" maxlength="64"
            @input="scheduleScopeSearch" />
        </el-form-item>
        <el-form-item label="边别">
          <el-select v-model="scopeFilters.side" class="scope-field-filter" clearable placeholder="全部" @change="searchScope">
            <el-option v-for="option in SIDE_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
            <el-option label="未标注" value="none" />
          </el-select>
        </el-form-item>
        <el-form-item label="规格(mm)">
          <el-input-number :model-value="scopeFilters.dimensionMm" class="scope-field-filter" :controls="false"
            :min="1" :max="2147483647" :precision="0" placeholder="输入毫米数" @update:model-value="updateScopeDimension" />
        </el-form-item>
        <template v-if="task?.ledger === 'part'">
          <el-form-item label="料厚">
            <el-input v-model="scopeFilters.materialThickness" class="scope-field-filter" placeholder="输入料厚" maxlength="32"
              @input="scheduleScopeSearch" />
          </el-form-item>
          <el-form-item label="节数">
            <el-select v-model="scopeFilters.railSection" class="scope-field-filter" clearable placeholder="全部" @change="searchScope">
              <el-option v-for="option in RAIL_SECTION_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="产品类型">
            <el-select v-model="scopeFilters.productType" class="scope-field-filter" clearable placeholder="全部" @change="searchScope">
              <el-option v-for="option in PRODUCT_TYPE_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
            </el-select>
          </el-form-item>
        </template>
        <el-form-item label="关键词">
          <el-input v-model="scopeFilters.keywords" class="scope-field-filter" placeholder="跨字段模糊查询"
            maxlength="128" :title="STOCKTAKE_KEYWORD_HINT" @input="scheduleScopeSearch" @paste="pasteStocktakeKeywords" />
        </el-form-item>
        <div class="scope-search-footer">
          <div class="scope-selection-actions">
            <el-checkbox :model-value="scopeAllSelected || scopeSelectingAll"
              :indeterminate="selected.size > 0 && !scopeAllSelected && !scopeSelectingAll"
              :title="scopeAllSelected ? '清空本次抽盘的所有已选记录' : '选中当前查询的所有页'"
              :disabled="scopeLoading || scopeSelectingAll || busy || (!scopeTotal && !scopeAllSelected)"
              :aria-busy="scopeSelectingAll" @change="toggleAllScope">{{ scopeAllSelected ? '取消全选' : '全选' }}</el-checkbox>
            <el-checkbox v-model="scopeFilters.onlyNonZero" @change="searchScope">
              只看<span class="scope-nonzero-text">结存数≠0</span>的记录
            </el-checkbox>
          </div>
          <div class="scope-search-actions">
            <el-button :icon="Search" type="primary" plain native-type="submit">查询</el-button>
            <el-button :icon="RefreshLeft" @click="resetScopeFilters">重置</el-button>
          </div>
        </div>
      </el-form>
      <AppTable ref="scopeTable" v-loading="scopeLoading || scopeSelectingAll" class="scope-candidates" :data="candidates" :serial="false"
        row-key="id" :row-class-name="scopeCandidateClass" empty-text="未找到库存记录"
        :max-height="scopePageSize > defaultScopePageSize ? 360 : undefined" border @row-dblclick="toggleScopeRow">
        <el-table-column label="选择" width="46" fixed="left">
          <template #default="{ row, $index }">
            <el-checkbox :model-value="selected.has(row.id)" :aria-label="`选择第 ${scopeRowNumber($index)} 行`"
              :disabled="scopeLoading || scopeSelectingAll || busy" @change="toggleScope(row.id)" @dblclick.stop />
          </template>
        </el-table-column>
        <el-table-column type="index" label="序号" :index="scopeRowNumber" width="46" />
        <el-table-column prop="itemNo" label="产品代码" width="112" class-name="col-left" show-overflow-tooltip />
        <el-table-column :label="task?.ledger === 'part' ? '部件' : '产品名称'" min-width="120" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.productName || partName(row.partType) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger === 'dull'" label="产品部件" width="92" show-overflow-tooltip>
          <template #default="{ row }">{{ dullStockProductPartLabel(row.productPart) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger !== 'part'" label="生产单号" min-width="128" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ productionNoOf(row) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="scopeShowsOrderNo" label="订单号" width="106" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.orderNo || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger === 'finished'" :label="customerColumnLabel"
          min-width="102" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ displayCustomer(row) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger === 'finished'" label="批次" width="76" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ row.batchNo || '—' }}</template>
        </el-table-column>
        <el-table-column label="边别" width="48">
          <template #default="{ row }">{{ sideLabel(row.side) || '—' }}</template>
        </el-table-column>
        <el-table-column label="规格(mm)" width="78" show-overflow-tooltip>
          <template #default="{ row }">{{ row.dimensionMm || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger === 'part'" label="料厚" width="68" show-overflow-tooltip>
          <template #default="{ row }">{{ row.materialThickness || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger === 'part'" label="节数" width="56" show-overflow-tooltip>
          <template #default="{ row }">{{ railSectionLabel(row.railSection) || '—' }}</template>
        </el-table-column>
        <el-table-column v-if="task?.ledger === 'part'" label="产品类型" min-width="104" class-name="col-left" show-overflow-tooltip>
          <template #default="{ row }">{{ formatProductTypes(row.productType) || '—' }}</template>
        </el-table-column>
        <el-table-column label="结存" width="78">
          <template #default="{ row }">{{ row.qty }} {{ unitOf(row.unit) }}</template>
        </el-table-column>
      </AppTable>
      <AppPagination v-model:page="scopePage" v-model:size="scopePageSize" :total="scopeTotal" class="scope-pagination"
        :disabled="scopeLoading || scopeSelectingAll" @change="loadScope(scopePage)" />
      <template #footer>
        <div class="scope-footer">
          <span class="scope-selected-count" :class="{ 'has-selection': selected.size }" aria-live="polite">已选 <strong>{{ selected.size }}</strong> 行</span>
          <el-button class="scope-start" type="primary" :icon="VideoPlay" :disabled="scopeLoading || scopeSelectingAll || !selected.size"
            :loading="busy" @click="beginWithScope">开始盘点</el-button>
        </div>
      </template>
    </el-dialog>

    <el-dialog v-model="countVisible" class="stocktake-detail-dialog" :title="stage === 'initial' ? '初盘数据录入' : '分位置复盘'"
      :width="countDialogWidth" append-to-body>
      <div class="stocktake-dialog-body">
        <StocktakeLineSummary v-if="countLine" v-bind="lineSummary(countLine)" />
        <div v-if="countDraft.length" class="count-positions">
          <div v-for="(count, index) in countDraft" :key="index" class="count-position" :class="{ 'count-position--cutoff': task?.policy === 'cutoff' }">
            <div class="count-field">
              <div class="count-location-label">
                <label :for="`stocktake-location-${index}`">位置</label>
                <StocktakeOptionHelp v-if="stage === 'initial'" label="位置"
                  content="货物存放处；分多处存放时，建议改成实际位置名（如「装一」）" />
              </div>
              <el-input :id="`stocktake-location-${index}`" v-model="count.location" maxlength="96" :disabled="stage === 'recount' || !!count.original" placeholder="填写位置" />
            </div>
            <div class="count-field">
              <label :for="`stocktake-qty-${index}`">实盘数量<span v-if="countLine">（{{ unitOf(countLine.unit) }}）</span></label>
              <el-input-number :id="`stocktake-qty-${index}`" v-model="count.qty" :min="0" :max="2147483647"
                :precision="0" :controls="false" placeholder="填写数量" />
            </div>
            <div class="count-field count-time">
              <label :for="`stocktake-time-${index}`">实盘时间</label>
              <el-date-picker :id="`stocktake-time-${index}`" v-model="count.countedAt" type="datetime"
                :automatic-dropdown="false" value-format="YYYY-MM-DD HH:mm:ss" :placeholder="task?.shutdownId ? '填写现场实盘时间' : '选择实盘时间'" />
            </div>
            <div v-if="task?.policy === 'cutoff'" class="count-field count-order">
              <label :for="`stocktake-order-${index}`">同秒收发</label>
              <el-select :id="`stocktake-order-${index}`" v-model="count.sameSecond" placeholder="可选" clearable>
                <el-option label="实盘在收发前" value="before" /><el-option label="实盘在收发后" value="after" />
              </el-select>
            </div>
            <el-button v-if="stage === 'initial' && !count.original" class="count-remove" link type="danger" :icon="Delete"
              :aria-label="`移除位置 ${index + 1}`" @click="countDraft.splice(index, 1)">移除</el-button>
          </div>
        </div>
        <div class="count-tools">
          <el-button v-if="stage === 'initial'" size="small" :icon="Plus" @click="addLocation">添加位置</el-button>
          <span>未盘可留空，确认无实物时填 0。</span>
        </div>
      </div>
      <template #footer>
        <div class="count-footer">
          <StocktakeHelpButton :section="stage === 'initial' ? 'stocktake-count' : 'stocktake-review'" />
          <div>
            <el-button size="small" :icon="Close" :disabled="busy" @click="countVisible = false">取消</el-button>
            <el-button size="small" type="primary" :icon="Check" :loading="busy" @click="saveCount">保存计数</el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <el-dialog v-model="reasonVisible" title="差异处理" width="min(550px, 94vw)" append-to-body>
      <StocktakeLineSummary v-if="reasonLine && task?.ledger === 'dull'" v-bind="lineSummary(reasonLine)" class="stocktake-reason-summary" />
      <el-form label-width="90px">
        <el-form-item label="差异原因"><el-input v-model="reasonForm.reason" maxlength="255" type="textarea" /></el-form-item>
        <el-form-item v-if="reasonLine && !reasonLine.sourceId && reasonLine.disposition !== 'registered'" label="成品去向">
          <el-select v-model="reasonForm.disposition" :disabled="!userStore.hasPermission('stocktake:post')">
            <el-option label="待归属" value="pending" /><el-option label="纳入呆滞品" value="dull" />
            <el-option label="纳入无订单成品" value="unassigned" /><el-option label="并入已核实的订单行" value="linked" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="reasonForm.disposition === 'linked'" label="关联库存">
          <el-select v-model="reasonForm.linkedLineId" filterable :disabled="!userStore.hasPermission('stocktake:post')">
            <el-option v-for="line in task?.rows.filter((row) => row.sourceId)" :key="line.id"
              :value="line.id" :label="`#${line.id} ${line.source.itemNo} ${sourceLabel(line.source)}`" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :icon="Check" :loading="busy" @click="saveReason">保存</el-button></template>
    </el-dialog>

    <el-dialog v-model="foundVisible" title="登记账外成品" width="min(550px, 94vw)" append-to-body>
      <el-form label-width="90px">
        <el-form-item label="产品代码"><el-input v-model="foundForm.itemNo" maxlength="64" /></el-form-item>
        <el-form-item label="产品名称"><el-input v-model="foundForm.productName" maxlength="128" /></el-form-item>
        <el-form-item label="批次"><el-input v-model="foundForm.batchNo" maxlength="64" /></el-form-item>
        <el-form-item label="边别">
          <el-select v-model="foundForm.side"><el-option label="通用" value="" /><el-option label="左" value="left" /><el-option label="右" value="right" /></el-select>
        </el-form-item>
        <el-form-item label="规格 mm"><el-input-number v-model="foundForm.dimensionMm" :min="0" :precision="0" /></el-form-item>
        <el-form-item label="来源线索"><el-input v-model="foundForm.source" maxlength="96" /></el-form-item>
      </el-form>
      <template #footer><el-button type="primary" :icon="Check" :loading="busy" @click="saveFound">保存登记</el-button></template>
    </el-dialog>

    <el-dialog v-model="historyVisible" class="stocktake-detail-dialog" title="计数历史" :width="countDialogWidth" append-to-body>
      <div class="stocktake-dialog-body">
        <StocktakeLineSummary v-if="historyLine" v-bind="lineSummary(historyLine)" />
        <AppTable v-if="history.length" :data="history" row-key="id" border :serial-width="44" max-height="430">
          <el-table-column prop="roundNo" label="轮次" width="50" />
          <el-table-column label="阶段" width="56"><template #default="{ row }">{{ row.stage === 'initial' ? '初盘' : '复盘' }}</template></el-table-column>
          <el-table-column prop="location" label="位置" min-width="84" class-name="col-left" show-overflow-tooltip />
          <el-table-column label="实盘数量" width="86" show-overflow-tooltip><template #default="{ row }">{{ row.qty }} {{ historyLine && unitOf(historyLine.unit) }}</template></el-table-column>
          <el-table-column prop="operatorName" label="操作人" min-width="80" show-overflow-tooltip />
          <el-table-column label="实盘时间" width="160"><template #default="{ row }">{{ clock(row.countedAt) }}</template></el-table-column>
        </AppTable>
        <el-empty v-else class="count-history-empty" description="暂无计数记录" :image-size="52" />
      </div>
      <template #footer><el-button size="small" :icon="Close" @click="historyVisible = false">关闭</el-button></template>
    </el-dialog>

    <el-dialog v-model="previewVisible" title="库存调整预览" width="min(850px, 95vw)" append-to-body>
      <template v-if="preview">
        <p class="adjustment-preview-hint">确认后，系统会根据核实后的盘点差额调整库存。</p>
        <el-alert v-for="issue in preview.errors" :key="issue.lineId" :title="issue.message" type="warning" :closable="false" />
        <AppTable :data="preview.rows.filter((row) => row.delta)" row-key="id" max-height="360" empty-text="本单无库存调整差额">
          <el-table-column label="产品代码" min-width="100"><template #default="{ row }">{{ row.source.itemNo }}</template></el-table-column>
          <el-table-column v-if="task?.ledger === 'dull'" label="产品部件" width="92" show-overflow-tooltip>
            <template #default="{ row }">{{ dullStockProductPartLabel(row.source.productPart) || '—' }}</template>
          </el-table-column>
          <el-table-column prop="book" label="账面" width="90" /><el-table-column prop="actual" label="实盘" width="90" />
          <el-table-column prop="delta" label="差额" width="90" /><el-table-column label="单位" width="80"><template #default="{ row }">{{ unitOf(row.unit) }}</template></el-table-column>
          <el-table-column label="处理" min-width="140"><template #default="{ row }">{{ dispositionLabel(row.disposition) || '调整原库存' }}</template></el-table-column>
        </AppTable>
        <el-checkbox v-if="preview.requiresMovementCheck" v-model="movementsChecked">已核对期间收发和补录单据</el-checkbox>
      </template>
      <template #footer><el-button type="primary" :icon="CircleCheck" :loading="busy" :disabled="!preview || !!preview.errors.length || !movementsChecked" @click="confirmPost">确认库存调整</el-button></template>
    </el-dialog>

    <ImportDialog v-if="task" v-model="importVisible" title="导入盘点计数" action-icons
      tip="请填写各位置的实盘数量和实盘时间（北京时间），已核实为零时填写 0。"
      confirm-text="确认导入「{n}」中的实盘计数？行版本或台账单位不符时整批退回。"
      :download-template="() => exportStocktake(task!.id, task!.state === 'count' ? 'initial' : 'recount')"
      :template-disabled-reason="userStore.hasPermission('stocktake:export') ? undefined : '下载模板需要「导出盘点」权限，可上传同事提供的本单模板。'"
      :do-import="(file: File) => importStocktake(task!.id, task!.state === 'count' ? 'initial' : 'recount', file)"
      :summarize="importSummary"
      @done="reloadTask"
    />


  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox, type TableInstance, type TagProps } from 'element-plus';
import {
  ArrowDown, Back, Box, Check, CircleCheck, CircleClose, Close, Delete, DocumentAdd, DocumentChecked,
  Download, EditPen, FolderOpened, Link, Operation, Plus, Printer, Refresh, RefreshLeft, Search, Tickets, Upload, VideoPlay, View,
} from '@element-plus/icons-vue';
import {
  PART_TYPE_OPTIONS, PRODUCT_TYPE_OPTIONS, RAIL_SECTION_OPTIONS, SIDE_OPTIONS, STOCKTAKE_LEDGER_LABEL,
  STOCKTAKE_CUTOFF_LABEL, STOCKTAKE_DIFFERENCE_REPORTS, STOCKTAKE_MAX_SCOPE_ROWS, STOCKTAKE_POLICY_LABEL, STOCKTAKE_STATE_LABEL,
  dullStockProductPartLabel, isStocktakeDifference, normalizeStocktakeLocation, stocktakeDispositionLabel as dispositionLabel,
} from '@hb-oms/shared';
import AppDimensionToggle from '@/components/AppDimensionToggle.vue';
import AppPagination from '@/components/AppPagination.vue';
import AppTable from '@/components/AppTable.vue';
import ImportDialog from '@/components/ImportDialog.vue';
import { useClientPager } from '@/composables/useClientPager';
import { useCustomerDisplay } from '@/composables/useCustomerDisplay';
import { useDebouncedSearch } from '@/composables/useDebouncedSearch';
import { useDimensionView } from '@/composables/useDimensionView';
import { useResponsive } from '@/composables/useResponsive';
import { formatProductTypes, railSectionLabel, sideLabel } from '@/constants/dict';
import { useUserStore } from '@/stores/user';
import { formatDateTime } from '@/utils/date';
import { newCreateRequestId } from '@/utils/idempotency';
import {
  addStocktakeFound, exportStocktake, getStocktake, getStocktakeCandidateIds, getStocktakeCandidates, getStocktakeHistory, importStocktake, listStocktakeRegister,
  postStocktake, previewStocktake, refreshStocktakeLine, reverseStocktake, saveStocktakeCounts, startStocktake,
  submitStocktakeInitial, updateStocktakeLine, type CountStage, type FoundStock, type StocktakeCount,
  type StocktakeCandidateFilters, type StocktakeLine, type StocktakePosting, type StocktakeRegisterKind, type StocktakeRegisterRow,
  type StocktakeSource, type StocktakeTask,
} from '@/api/stocktake';
import StocktakeHelpButton from './StocktakeHelpButton.vue';
import StocktakeDifferenceDownload from './StocktakeDifferenceDownload.vue';
import StocktakeLineSummary from './StocktakeLineSummary.vue';
import StocktakeOptionHelp from './StocktakeOptionHelp.vue';
import {
  clock, pasteStocktakeKeywords, sourceLabel, STOCKTAKE_KEYWORD_HINT, stocktakeRegisterRoute, unitOf,
  useStocktakeTaskActions, type StocktakeShortcut,
} from './stocktake-view';

const route = useRoute();
const router = useRouter();
const userStore = useUserStore();
const { isMobile } = useResponsive();
const { customerNameHidden, displayCustomer } = useCustomerDisplay();
const customerColumnLabel = computed(() => customerNameHidden.value ? '客户代码' : '客户名称');
const { colLabel: dimensionLabel, text: dimensionText, toggle: toggleDimensionUnit } = useDimensionView();
const loading = ref(false);
const loadFailed = ref(false);
const task = ref<Awaited<ReturnType<typeof getStocktake>>>();
const detailTable = ref<{ tableRef?: TableInstance }>();
const detailLines = computed(() => task.value?.rows ?? []);
const differenceCount = computed(() => {
  const state = task.value?.state;
  return state === 'review' || state === 'posted' ? detailLines.value.filter(row => isStocktakeDifference(state, row)).length : 0;
});
const onlyNeedsRefresh = ref(false);
const refreshPendingRows = computed(() => task.value?.state === 'count' || task.value?.state === 'review'
  ? detailLines.value.filter(lineNeedsRefresh) : []);
const filteredDetailLines = computed(() => onlyNeedsRefresh.value && refreshPendingRows.value.length
  ? refreshPendingRows.value : detailLines.value);
const { page: linePage, size: linePageSize, total: lineTotal, paged: visibleLines } = useClientPager(filteredDetailLines);
const scopeVisible = ref(false);
const { schedule: debounceScopeSearch, cancel: cancelScopeSearch } = useDebouncedSearch(searchScope);
const scopeTable = ref<{ tableRef?: TableInstance }>();
const scopeLoading = ref(false);
const scopeSelectingAll = ref(false);
const scopeFilters = ref<Omit<StocktakeCandidateFilters, 'ledger'>>({ onlyNonZero: false });
const defaultScopePageSize = 10;
const scopePage = ref(1);
const scopePageSize = ref(defaultScopePageSize);
const scopeTotal = ref(0);
let scopeRequestId = 0;
let scopeAppliedFilters: Omit<StocktakeCandidateFilters, 'ledger'> = {};
const selected = ref(new Set<number>());
const scopeAllIds = ref<number[]>([]);
const candidates = ref<Array<StocktakeSource & { qty: number; unit: string }>>([]);
const scopeAllSelected = computed(() => {
  if (!scopeTotal.value) return selected.value.size > 0;
  const ids = candidates.value.length === scopeTotal.value ? candidates.value.map(row => row.id) : scopeAllIds.value;
  return ids.length > 0 && ids.every(id => selected.value.has(id));
});
const scopeShowsOrderNo = ref(false);
const scopeRowNumber = (index: number) => (scopePage.value - 1) * scopePageSize.value + index + 1;
const scopeCandidateClass = ({ row }: { row: StocktakeSource }) => selected.value.has(row.id) ? 'scope-row-selected' : '';
const countDialogWidth = computed(() => task.value?.policy === 'cutoff' ? '740px' : '620px');
const countVisible = ref(false);
const countLine = ref<StocktakeLine>();
const stage = ref<CountStage>('initial');
const countDraft = ref<Array<{ location: string; qty: number | null | undefined; countedAt: string; sameSecond?: 'before' | 'after'; original?: StocktakeCount }>>([]);
const selectedReversals = ref<number[]>([]);
const reasonVisible = ref(false);
const reasonLine = ref<StocktakeLine>();
const reasonForm = reactive({ reason: '', disposition: '', linkedLineId: undefined as number | undefined });
const foundVisible = ref(false);
const foundForm = reactive<FoundStock>({ itemNo: '', productName: '' });
const historyVisible = ref(false);
const historyLine = ref<StocktakeLine>();
const history = ref<StocktakeCount[]>([]);
const previewVisible = ref(false);
const preview = ref<Awaited<ReturnType<typeof previewStocktake>>>();
const movementsChecked = ref(false);
const postRequestId = ref('');
const importVisible = ref(false);
const countedRows = computed(() => task.value?.rows.filter(row => row.initialCounts.length).length ?? 0);
const countedPercent = computed(() => {
  const total = task.value?.rows.length ?? 0;
  return total ? Math.floor(countedRows.value / total * 100) : 0;
});
const sourceColumns = computed(() => {
  const snapshots = task.value?.rows.map(row => row.source) ?? [];
  return {
    productionNo: snapshots.some(productionNoOf),
    orderNo: snapshots.some(source => !productionNoOf(source) && source.orderNo),
    customer: snapshots.some(source => source.customerName || source.customerCode || source.legacyCustomerCode),
    batchNo: snapshots.some(source => source.batchNo),
    materialThickness: snapshots.some(source => source.materialThickness),
    railSection: snapshots.some(source => source.railSection),
    productType: snapshots.some(source => source.productType),
    source: task.value?.ledger !== 'dull' && snapshots.some(source => source.source),
  };
});
const canAssociateFound = computed(() => task.value?.state === 'count' && task.value.ledger === 'finished' && userStore.hasPermission('stocktake:count'));
const stateTone: Record<StocktakeTask['state'], TagProps['type']> = { draft: 'info', count: 'primary', review: 'warning', posted: 'success', cancelled: 'info' };
const { busy, canManage, canDeleteTask, perform, cancelTask, deleteTask, exporting, exportTask, downloadFieldSheet }
  = useStocktakeTaskActions(reloadTask, async (id) => {
    if (route.name === 'StocktakeDetail' && Number(route.query.id) === id) {
      await router.replace({ path: '/stocktake', query: { tab: task.value?.shutdownId ? 'shutdown' : undefined } });
    }
  });

const importSummary = (result: { affected: number }) => `成功保存 ${result.affected} 条计数`;
const helpSectionByState: Record<StocktakeTask['state'], string> = {
  draft: 'stocktake-start',
  count: 'stocktake-count',
  review: 'stocktake-review',
  posted: 'stocktake-posted',
  cancelled: 'stocktake-posted',
};
const postingLabel = { post: '库存调整', reverse: '冲销', correct: '补单更正' };
const partName = (part?: string) => ({ outer: '外轨', middle: '中轨', inner: '内轨' })[part as 'outer' | 'middle' | 'inner'] ?? '';

function productionNoOf(source: StocktakeSource) {
  // 呆滞品盘点快照沿用 source 字段保存生产单号。
  return source.productionNo || (task.value?.ledger === 'dull' ? source.source : undefined);
}

function lineSummary(row: StocktakeLine) {
  const { source } = row;
  return {
    name: source.productName || partName(source.partType) || '库存明细',
    code: source.itemNo,
    productPart: task.value?.ledger === 'dull' ? dullStockProductPartLabel(source.productPart) : undefined,
    productionNo: productionNoOf(source),
    specification: source.dimensionMm ? dimensionText(source.dimensionMm) : '',
  };
}

function recordedInitialQty(row: StocktakeLine) {
  if (!row.initialCounts.length) return '—';
  return row.initialCounts.reduce((total, count) => total + count.qty, 0);
}

function lineStatus(row: StocktakeLine) {
  if (row.postings.some((entry) => entry.action === 'reverse')) return '已冲销';
  if (row.postings.length) return '已调整';
  if (lineNeedsRefresh(row)) return '待重新取数';
  if (!row.initialCounts.length) return '未盘';
  if (row.needsRecount && !row.recountComplete) return '待复盘';
  return dispositionLabel(row.disposition) || (row.recountComplete ? '已复盘' : '已初盘');
}

function lineNeedsRefresh(row: StocktakeLine) {
  return row.needsRefresh ?? Boolean(row.final?.needsRefresh || row.initial?.needsRefresh && !row.recountComplete);
}

const canEditLines = computed(() => task.value?.state === 'count' || task.value?.state === 'review');
const canRefreshLines = computed(() => canEditLines.value && (task.value?.policy === 'recount' || task.value?.policy === 'cutoff'));
const lineActionWidth = computed(() => {
  if (task.value?.state === 'review') return canRefreshLines.value ? 340 : 264;
  return canRefreshLines.value ? 204 : 120;
});
const needsRefreshBeforeCount = (row: StocktakeLine) => task.value?.policy === 'recount' && lineNeedsRefresh(row);
const canInitial = (row: StocktakeLine) => !needsRefreshBeforeCount(row)
  && (task.value?.state === 'count' || task.value?.state === 'review' && !row.recounts.length);
const reversible = (row: StocktakeLine) => !row.postings.some((entry) => entry.action === 'reverse')
  && row.postings.reduce((total, entry) => total + entry.delta, 0) !== 0;

let currentLoad = 0;
async function loadTask() {
  if (route.name !== 'StocktakeDetail') return;
  const request = ++currentLoad;
  const id = Number(route.query.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    loadFailed.value = true;
    loading.value = false;
    return;
  }
  loading.value = true;
  loadFailed.value = false;
  try {
    const detail = await getStocktake(id);
    if (request !== currentLoad || route.name !== 'StocktakeDetail') return;
    detailTable.value?.tableRef?.clearSelection();
    selectedReversals.value = [];
    task.value = detail;
    return detail;
  } catch {
    if (request === currentLoad) loadFailed.value = true;
  } finally {
    if (request === currentLoad) loading.value = false;
  }
}

async function reloadTask() {
  await loadTask();
}

watch([linePage, linePageSize], () => detailTable.value?.tableRef?.setScrollTop(0), { flush: 'post' });
watch(refreshPendingRows, (rows) => { if (!rows.length) onlyNeedsRefresh.value = false; });

watch(() => route.query.id, async () => {
  if (route.name !== 'StocktakeDetail') return;
  task.value = undefined;
  onlyNeedsRefresh.value = false;
  linePage.value = 1;
  scopeVisible.value = countVisible.value = reasonVisible.value = foundVisible.value = false;
  historyVisible.value = previewVisible.value = importVisible.value = false;
  const shortcut = window.history.state?.stocktakeShortcut as StocktakeShortcut | null | undefined;
  if (shortcut) {
    // 列表快捷入口只执行一次，刷新和重新打开页签时直接查看详情。
    window.history.replaceState({ ...window.history.state, stocktakeShortcut: null }, '');
  }
  const detail = await loadTask();
  if (!detail || !shortcut) return;
  if (detail.state !== shortcut.state) {
    ElMessage.warning('盘点单状态已变更，请按当前状态操作');
    return;
  }
  await nextTick();
  if (route.name !== 'StocktakeDetail' || Number(route.query.id) !== detail.id) return;
  if (shortcut.action === 'associate') {
    await openAssociatedStock(shortcut, detail.id);
    return;
  }
  if (shortcut.action === 'start' && detail.state === 'draft' && canManage.value) await prepareStart();
  if (shortcut.action === 'preview' && detail.state === 'review' && userStore.hasPermission('stocktake:post')) await showPreview();
  if (shortcut.action === 'import' && (
    detail.state === 'count' && userStore.hasPermission('stocktake:count')
    || detail.state === 'review' && userStore.hasPermission('stocktake:recount')
  )) openImport();
}, { immediate: true });

function goBack() {
  const tab = task.value?.shutdownId || route.query.tab === 'shutdown' ? 'shutdown' : undefined;
  return router.push({ path: '/stocktake', query: { tab } });
}
function openRegister(kind: StocktakeRegisterKind) {
  return router.push({ name: stocktakeRegisterRoute(kind), query: { fromTask: task.value?.id } });
}

async function openAssociatedStock(shortcut: Extract<StocktakeShortcut, { action: 'associate' }>, taskId: number) {
  if (!canAssociateFound.value) return;
  try {
    const { list } = await listStocktakeRegister(shortcut.kind, { recordId: shortcut.recordId, pageSize: 1 });
    if (route.name !== 'StocktakeDetail' || task.value?.id !== taskId || !canAssociateFound.value) return;
    const row = list[0];
    if (!row || shortcut.kind === 'unassigned' && (row.balanceQty ?? 0) <= 0) {
      ElMessage.warning('这条成品记录已无法关联，请返回清单重新选择');
      return;
    }
    reuseFound(row, shortcut.kind);
  } catch {
    // 请求层已提示错误。
  }
}

async function prepareStart() {
  const draft = task.value;
  if (!draft) return;
  selected.value.clear();
  if (draft.fullScope) {
    try {
      await ElMessageBox.confirm(
        '开始全盘后，系统会记录盘点范围内的账面库存，供实盘对账，并按当前设置处理盘中收发。',
        '开始盘点',
        { type: 'warning', confirmButtonText: '开始盘点' },
      );
    } catch { return; }
    if (route.name === 'StocktakeDetail' && task.value?.id === draft.id) await beginWithScope();
  } else {
    scopePageSize.value = defaultScopePageSize;
    scopeShowsOrderNo.value = false;
    scopeTotal.value = 0;
    candidates.value = [];
    scopeVisible.value = true;
    await resetScopeFilters();
  }
}
function scheduleScopeSearch(value: unknown) {
  // 防抖期间暂停对上一批查询结果的操作，并忽略尚未返回的旧请求。
  scopeRequestId++;
  scopeLoading.value = true;
  scopeSelectingAll.value = false;
  debounceScopeSearch(value);
}

function updateScopeDimension(value: number | null | undefined) {
  const dimensionMm = value ?? undefined;
  if (scopeFilters.value.dimensionMm === dimensionMm) return;
  scopeFilters.value.dimensionMm = dimensionMm;
  scheduleScopeSearch(dimensionMm);
}

function resetScopeFilters() {
  scopeFilters.value = { onlyNonZero: false };
  return searchScope();
}

function searchScope() {
  cancelScopeSearch();
  const { customerName, customerCode, ...fields } = scopeFilters.value;
  scopeAppliedFilters = {
    ...fields,
    ...(customerNameHidden.value ? { customerCode } : { customerName }),
    side: fields.side || undefined,
    partType: fields.partType || undefined,
    railSection: fields.railSection || undefined,
    productType: fields.productType || undefined,
    onlyNonZero: Boolean(fields.onlyNonZero),
  };
  scopeAllIds.value = [];
  return loadScope(1);
}

function cancelScopeQueries() {
  cancelScopeSearch();
  scopeRequestId++;
  scopeLoading.value = false;
  scopeSelectingAll.value = false;
}

watch(customerNameHidden, () => {
  if (!scopeVisible.value || task.value?.ledger !== 'finished') return;
  const { customerName, customerCode, ...filters } = scopeAppliedFilters;
  delete scopeFilters.value.customerName;
  delete scopeFilters.value.customerCode;
  scopeAppliedFilters = filters;
  if (customerName?.trim() || customerCode?.trim() || filters.keywords?.trim()) {
    void searchScope();
  }
});

async function loadScope(page: number) {
  const current = task.value;
  if (!current || !scopeVisible.value) return;
  const requestId = ++scopeRequestId;
  const isCurrent = () => requestId === scopeRequestId && scopeVisible.value
    && route.name === 'StocktakeDetail' && task.value?.id === current.id;
  scopePage.value = page;
  scopeSelectingAll.value = false;
  scopeLoading.value = true;
  try {
    const result = await getStocktakeCandidates({
      ledger: current.ledger, ...scopeAppliedFilters, page, pageSize: scopePageSize.value,
    });
    if (!isCurrent()) return;
    candidates.value = result.list;
    scopeTotal.value = result.total;
    if (current.ledger === 'finished' && result.list.some((row) => !row.productionNo && row.orderNo)) {
      scopeShowsOrderNo.value = true;
    }
    scopeTable.value?.tableRef?.setScrollTop(0);
  } catch {
    if (!isCurrent()) return;
    candidates.value = [];
    scopeTotal.value = 0;
    scopePage.value = 1;
  } finally {
    if (requestId === scopeRequestId) scopeLoading.value = false;
  }
}
async function toggleAllScope() {
  const current = task.value;
  if (scopeAllSelected.value) {
    selected.value.clear();
    scopeAllIds.value = [];
    return;
  }
  if (!current || scopeLoading.value || scopeSelectingAll.value || !scopeTotal.value) return;
  const requestId = scopeRequestId;
  scopeSelectingAll.value = true;
  try {
    const ids = await getStocktakeCandidateIds({ ledger: current.ledger, ...scopeAppliedFilters });
    if (requestId !== scopeRequestId || !scopeVisible.value || route.name !== 'StocktakeDetail' || task.value?.id !== current.id) return;
    const next = new Set([...selected.value, ...ids]);
    if (next.size > STOCKTAKE_MAX_SCOPE_ROWS) {
      ElMessage.warning(`一次抽盘最多选择 ${STOCKTAKE_MAX_SCOPE_ROWS} 行，请缩小查询范围或取消部分已选行`);
      return;
    }
    selected.value = next;
    scopeAllIds.value = ids;
  } catch {
    // 请求层已提示错误。
  } finally {
    if (requestId === scopeRequestId) scopeSelectingAll.value = false;
  }
}
function toggleScope(id: number) {
  if (scopeLoading.value || scopeSelectingAll.value || busy.value) return;
  if (selected.value.has(id)) selected.value.delete(id);
  else if (selected.value.size >= STOCKTAKE_MAX_SCOPE_ROWS) ElMessage.warning(`一次抽盘最多选择 ${STOCKTAKE_MAX_SCOPE_ROWS} 行`);
  else selected.value.add(id);
}
function toggleScopeRow(row: StocktakeSource) {
  toggleScope(row.id);
}
async function beginWithScope() {
  await perform(() => startStocktake(task.value!.id, [...selected.value]), () => { scopeVisible.value = false; });
}

function openImport() {
  importVisible.value = true;
}
function openCount(row: StocktakeLine, kind: CountStage) {
  countLine.value = row;
  stage.value = kind;
  const recounts = new Map(row.recounts.map(item => [normalizeStocktakeLocation(item.location), item]));
  countDraft.value = row.initialCounts.map((entry) => {
    const existing = kind === 'initial' ? entry : recounts.get(normalizeStocktakeLocation(entry.location));
    return {
      location: entry.location, qty: existing?.qty,
      countedAt: existing ? clock(existing.countedAt) : defaultCountTime(),
      sameSecond: sameSecondOf(existing),
      original: existing,
    };
  });
  if (!countDraft.value.length) addLocation();
  countVisible.value = true;
}
function sameSecondOf(count?: StocktakeCount) {
  return count?.countedAt.endsWith('.000001') ? 'before' : count?.countedAt.endsWith('.999999') ? 'after' : undefined;
}
function defaultCountTime() {
  // 停产期间可用纸单清点后补录，即使页面跨复工一直开着，也应按现场记录填写时间。
  return task.value?.shutdownId ? '' : formatDateTime(new Date());
}
function addLocation() {
  countDraft.value.push({ location: countDraft.value.length ? '' : '默认位置', qty: undefined, countedAt: defaultCountTime() });
}
async function saveCount() {
  if (countDraft.value.some(count => count.original && count.qty == null)) {
    ElMessage.warning('已保存的位置须填写数量，确认无实物时填 0');
    return;
  }
  const filled = countDraft.value.filter((count) => count.qty !== null && count.qty !== undefined);
  if (!filled.length || filled.some((count) => !count.location.trim() || !count.countedAt)) {
    ElMessage.warning('请填写位置、数量和实盘时间');
    return;
  }
  if (new Set(filled.map(entry => normalizeStocktakeLocation(entry.location))).size !== filled.length) {
    ElMessage.warning('同一库存行的位置不能重复');
    return;
  }
  const changed = filled.filter(({ original, qty, countedAt, sameSecond }) => !original || qty !== original.qty
    || countedAt !== clock(original.countedAt) || (sameSecond || undefined) !== sameSecondOf(original));
  if (!changed.length) {
    countVisible.value = false;
    return;
  }
  await performCountAction(() => saveStocktakeCounts(task.value!.id, stage.value, changed.map((entry) => ({
    lineId: countLine.value!.id, version: countLine.value!.version, location: entry.location, qty: entry.qty!,
    countedAt: entry.countedAt, sameSecond: entry.sameSecond || undefined,
  }))), () => { countVisible.value = false; });
}

function submitInitial() {
  return performCountAction(() => submitStocktakeInitial(task.value!.id));
}

async function performCountAction(action: () => Promise<unknown>, finished?: () => void) {
  try {
    await perform(action, finished);
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 409) await reloadTask();
  }
}
function openReason(row: StocktakeLine) {
  reasonLine.value = row;
  Object.assign(reasonForm, { reason: row.reason ?? '', disposition: row.disposition ?? '', linkedLineId: row.linkedLineId ?? undefined });
  reasonVisible.value = true;
}
async function saveReason() {
  const canSetDisposition = userStore.hasPermission('stocktake:post') && reasonForm.disposition !== 'registered';
  await perform(() => updateStocktakeLine(task.value!.id, reasonLine.value!.id, {
    reason: reasonForm.reason, disposition: canSetDisposition ? reasonForm.disposition || undefined : undefined,
    linkedLineId: canSetDisposition && reasonForm.disposition === 'linked' ? reasonForm.linkedLineId : undefined, version: reasonLine.value!.version,
  }), () => { reasonVisible.value = false; });
}
function openFound() {
  Object.assign(foundForm, { itemNo: '', productName: '', batchNo: '', side: '', dimensionMm: 0, source: '', originLineId: undefined, originUnassignedId: undefined });
  foundVisible.value = true;
}
function reuseFound(row: StocktakeRegisterRow, kind: StocktakeRegisterKind) {
  openFound();
  const { itemNo, productName, side, batchNo, dimensionMm, source } = row.source;
  Object.assign(foundForm, { itemNo, productName, side, batchNo, dimensionMm, source,
    originLineId: kind === 'pending' ? row.id : undefined,
    originUnassignedId: kind === 'unassigned' ? row.id : undefined });
}
async function saveFound() {
  await perform(() => addStocktakeFound(task.value!.id, { ...foundForm }), () => { foundVisible.value = false; });
}
async function openHistory(row: StocktakeLine) {
  const current = task.value;
  if (!current) return;
  const records = await getStocktakeHistory(current.id, row.id);
  if (route.name !== 'StocktakeDetail' || task.value?.id !== current.id) return;
  historyLine.value = row;
  history.value = records;
  historyVisible.value = true;
}
async function showPreview() {
  const current = task.value;
  if (!current) return;
  const result = await previewStocktake(current.id);
  if (route.name !== 'StocktakeDetail' || task.value?.id !== current.id) return;
  preview.value = result;
  movementsChecked.value = !result.requiresMovementCheck;
  postRequestId.value = newCreateRequestId();
  previewVisible.value = true;
}
async function confirmPost() {
  await perform(() => postStocktake(task.value!.id, preview.value!.version, postRequestId.value, movementsChecked.value), () => { previewVisible.value = false; });
}
function selectReversals(rows: StocktakeLine[]) {
  selectedReversals.value = rows.map((row) => row.id);
}

function reverseLine(row: StocktakeLine) { return reverseLines([row.id]); }
async function reverseLines(ids: number[]) {
  let reason: string;
  try {
    const result = await ElMessageBox.prompt('请输入冲销原因', '冲销盘点行', { inputValidator: (value) => !!value?.trim() || '请输入原因' });
    reason = result.value.trim();
  } catch { return; }
  await perform(() => reverseStocktake(task.value!.id, ids, reason, newCreateRequestId()));
}
</script>

<style scoped>
@media (width > 768px) {
  /* 内容刚好放得下时，底部留白随剩余空间收缩。 */
  :global(.el-main.main:has(> .stocktake-detail)) { padding-bottom: 0; }
  :global(.el-main.main:has(> .stocktake-detail)::after) {
    content: '';
    flex: 0 1 var(--hb-page-padding);
  }
}
.detail-header, .detail-title, .detail-actions, .detail-action-group, .detail-section-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.detail-header, .detail-actions, .detail-section-heading { justify-content: space-between; }
.stocktake-detail :deep(.detail-summary > .el-card__body), .stocktake-detail :deep(.detail-lines > .el-card__body) {
  padding: clamp(12px, 1.2vw, 18px);
}
.detail-title h1, .detail-section-heading h2 { margin: 0; font-weight: 600; }
.detail-title h1 { font-size: clamp(16px, 1.15rem, 19px); }
.detail-section-heading h2 { font-size: var(--hb-font-size-base); }
.detail-fields {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 6px clamp(12px, 1vw, 20px);
  margin: 12px 0;
  padding: 8px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-lighter);
}
.detail-fields > div {
  display: flex;
  align-items: baseline;
  min-width: 0;
  max-width: 100%;
}
.detail-fields dt, .detail-progress { color: var(--el-text-color-secondary); font-size: var(--hb-font-size-small); }
.detail-fields dt { flex-shrink: 0; }
.detail-fields dd { margin: 0; min-width: 0; color: var(--el-text-color-primary); font-weight: 500; overflow-wrap: anywhere; }
.detail-time, .detail-progress { font-variant-numeric: tabular-nums; }
.draft-note { margin: 0 0 10px; color: var(--el-text-color-secondary); }
.detail-actions { gap: 8px 16px; }
.detail-action-group { gap: 8px; }
.detail-action-group-end { margin-inline-start: auto; }
.detail-action-group > .el-button { margin-left: 0; }
.detail-section-heading { margin-bottom: 10px; }
.detail-progress { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.detail-progress :deep(.el-checkbox) { margin-right: 4px; }
.detail-progress :deep(.el-progress) { width: clamp(60px, 12vw, 154px); }
.detail-progress b { color: var(--el-text-color-primary); }
.detail-lines :deep(.line-state:has(+ .line-actions.el-table-fixed-column--right)) { border-right: 0; }
.detail-lines :deep(.line-actions.el-table-fixed-column--right) { border-left: var(--el-table-border); }
.line-action-buttons { display: inline-flex; align-items: center; gap: 6px; vertical-align: middle; white-space: nowrap; }
.line-action-buttons > .el-button + .el-button { margin-inline-start: 0; }
.scope-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.scope-heading h2 { margin: 0; font-size: var(--hb-font-size-large); font-weight: 600; }
.scope-heading-icon {
  width: var(--hb-control-size-base);
  height: var(--hb-control-size-base);
  border-radius: var(--el-border-radius-base);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: var(--hb-font-size-large);
}
.scope-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(176px, 1fr));
  gap: var(--hb-space-sm) var(--hb-space-md);
  margin-bottom: var(--hb-space-md);
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-lighter);
}
.scope-filters :deep(.el-form-item) { min-width: 0; margin: 0; align-items: center; }
.scope-filters :deep(.el-form-item__label) { justify-content: flex-start; color: var(--el-text-color-regular); }
.scope-filters :deep(.el-form-item__content) { min-width: 0; flex: 1; }
.scope-filters :deep(.scope-field-filter) { width: 100%; }
.scope-search-footer, .scope-selection-actions, .scope-search-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.scope-search-footer {
  grid-column: 1 / -1;
  justify-content: space-between;
  padding-top: var(--hb-space-sm);
  border-top: 1px solid var(--el-border-color-lighter);
}
.scope-selection-actions { column-gap: 20px; }
.scope-nonzero-text { color: var(--el-color-danger); }
.scope-search-actions { margin-inline-start: auto; }
.scope-search-actions > .el-button + .el-button { margin-left: 0; }
.scope-search-footer :deep(.el-checkbox) { margin-right: 0; }
.scope-candidates { border-radius: var(--el-border-radius-base); }
.scope-candidates :deep(.el-table__body tr.el-table__row.scope-row-selected > td.el-table__cell) {
  background-color: var(--el-color-primary-light-9);
}
.scope-pagination { margin-top: var(--hb-space-md); }
.scope-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--hb-space-sm);
  padding-top: var(--hb-space-md);
  border-top: 1px solid var(--el-border-color-lighter);
}
.scope-selected-count {
  padding: 4px 10px;
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-light);
  color: var(--el-text-color-regular);
  font-variant-numeric: tabular-nums;
}
.scope-selected-count strong { font-size: var(--hb-font-size-medium); font-weight: 600; }
.scope-selected-count.has-selection { background: var(--el-color-primary-light-9); color: var(--el-color-primary-dark-2); }
.scope-start { min-width: 108px; }
.stocktake-expand { padding: 8px 24px; }
.adjustment-preview-hint { margin: 0 0 12px; color: var(--el-text-color-secondary); }
.count-entry { display: flex; gap: 16px; flex-wrap: wrap; margin-block: 5px; }
:global(.stocktake-detail-dialog .el-dialog__title) { font-weight: 600; }
.stocktake-dialog-body { display: grid; gap: 12px; }
.stocktake-reason-summary { margin-bottom: 12px; }
.count-positions {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: var(--el-border-radius-base);
}
.count-position {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(90px, 0.68fr) minmax(180px, 1.2fr) 50px;
  gap: 10px;
  align-items: end;
  padding: 10px 12px;
}
.count-position + .count-position { border-top: 1px solid var(--el-border-color-lighter); }
.count-position--cutoff {
  grid-template-columns: minmax(0, 1fr) minmax(90px, 0.68fr) minmax(180px, 1.2fr) minmax(112px, 0.85fr) 50px;
}
.count-field { display: grid; gap: 5px; min-width: 0; }
.count-field label { color: var(--el-text-color-regular); font-size: var(--hb-font-size-small); font-weight: 500; }
.count-location-label { display: flex; align-items: center; }
.count-field :deep(.el-input-number), .count-field :deep(.el-date-editor) { width: 100%; }
.count-field :deep(.el-input-number .el-input__inner) { text-align: left; }
.count-remove { grid-column: -2 / -1; justify-self: end; min-height: var(--hb-control-size-base); }
.count-tools, .count-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.count-tools { color: var(--el-text-color-secondary); font-size: var(--hb-font-size-small); }
.count-footer { justify-content: space-between; }
.count-history-empty { --el-empty-padding: 12px 0; --el-empty-description-margin-top: 8px; }
@media (max-width: 720px) {
  .count-position--cutoff { grid-template-columns: minmax(0, 1fr) minmax(90px, 0.68fr) minmax(180px, 1.2fr) 50px; }
  .count-order { grid-column: 1 / span 2; }
}
@media (max-width: 767.98px) {
  .scope-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .scope-filters :deep(.el-form-item) { align-items: stretch; }
  .scope-filters :deep(.el-form-item__label) { margin-bottom: var(--hb-space-xs); }
  .scope-search-actions { margin-inline-start: 0; }
}
@media (max-width: 560px) {
  .count-position, .count-position--cutoff { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .count-time, .count-order { grid-column: 1 / -1; }
  .count-remove { min-height: var(--hb-control-size-small); }
}
</style>
