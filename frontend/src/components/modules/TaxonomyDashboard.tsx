// src/components/modules/TaxonomyDashboard.tsx
import React, { useState, useRef, useEffect, useMemo, useCallback, useLayoutEffect } from 'react';
import { useStore } from '../../store/useStore';
import type { Annotation } from '../../store/useStore';
import { AnnotationTable, type AnnotationTableOverlapState } from './AnnotationTable';
import { 
  Tags, Settings, Trash2, ArrowRight, Eraser,
  Plus, Check, X, Loader2, AlertCircle, Download, Activity,
  LayoutDashboard, ChevronDown, ChevronLeft, ChevronRight,
  Layers, ShieldCheck, CheckSquare, Square,
  Table2, GripVertical,
} from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '../ui/select';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { OperationProgress } from '../ui/OperationProgress';
import { fetchProjectStatistics, getFileContent, getPreviewImageUrl, getTaxonomyCacheStatus, runTaxonomyJob, type TaxonomyJobOperation, type TaxonomyJobState } from '../../api/client';
import { saveDirtyAnnotations } from '../../lib/annotationSaveService';
import { useTranslation } from 'react-i18next';
import { ATTRIBUTE_COLUMN_PALETTE, TAXONOMY_COLORS } from '../../config/colors';
import { showDialog, useDialogStore, type DialogOptions, type DialogResultDetail } from '../../store/useDialogStore';
import { getSecondaryLabelFolderPaths, normalizeLabelFolderPath, uniqueLabelFolderPaths, useLabelFoldersIndex } from '../../hooks/useLabelFolderIndex';

interface TaxonomyDashboardProps {
  onClose?: () => void;
  onCacheTimestampChange?: (timestamp: string | null) => void;
}

type TaxonomyDashboardTab = 'overview' | 'annotationTable' | 'classes' | 'attributes';
type OverviewDistributionTab = 'shape' | 'class' | 'attribute';

interface TaxonomyDashboardViewState {
  activeTab?: TaxonomyDashboardTab;
  annotationTableOverlap?: AnnotationTableOverlapState;
  selectedClassId?: string | null;
  selectedAttributeId?: string | null;
  selectedAttributeValue?: string | null;
  previewStem?: string | null;
  previousPreviewStem?: string | null;
  previewViewId?: string;
  expanded?: {
    taxonomy?: boolean;
    classes?: boolean;
    attributes?: boolean;
  };
}

interface TaxonomyProcessingProgress {
  operationKey: number;
  stageIndex: number;
  stageCount: number;
  stageName: string;
  current: number;
  total: number;
}

interface MergeTargetDraft {
  id: string;
  name: string;
  color: string;
}

interface MergeConnectionLine {
  sourceId: string;
  targetId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
}

interface MergeSelectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type MergeAttributeMode = 'single' | 'perTarget';

const TAXONOMY_VIEW_STATE_PREFIX = 'multiAnno_taxonomy_dashboard_view';
const taxonomyViewStateMemory = new Map<string, TaxonomyDashboardViewState>();

const getTaxonomyViewStateKey = (
  projectMetaPath?: unknown,
  workspacePath?: unknown,
  projectName?: unknown,
  labelFolders?: readonly string[],
) => {
  const projectIdentity = [projectMetaPath, workspacePath, projectName]
    .find((value) => typeof value === 'string' && value.trim()) || 'default';
  const labelIdentity = (labelFolders || []).join('\n');
  return `${TAXONOMY_VIEW_STATE_PREFIX}:${encodeURIComponent(`${String(projectIdentity).trim()}|labels:${labelIdentity}`)}`;
};

const readTaxonomyViewState = (key: string): TaxonomyDashboardViewState | null => {
  if (typeof window === 'undefined') return null;

  const remembered = taxonomyViewStateMemory.get(key);
  if (remembered) return remembered;

  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    taxonomyViewStateMemory.set(key, parsed);
    return parsed;
  } catch (error) {
    console.warn('Failed to restore Taxonomy Manager view state:', error);
    return null;
  }
};

const isTaxonomyDashboardTab = (value: unknown): value is TaxonomyDashboardTab => (
  value === 'overview' || value === 'annotationTable' || value === 'classes' || value === 'attributes'
);

type DistributionViewMode = 'table' | 'bar' | 'pie' | 'histogram';
type DistributionRowKey = 'group' | 'label' | 'secondary' | 'count' | 'share';

interface DistributionRow {
  group?: string;
  label: string;
  secondary?: string;
  count: number;
  share: number;
}

interface DistributionColumn {
  key: DistributionRowKey;
  label: string;
}

interface DistributionSeries {
  label: string;
  count: number;
  color?: string;
}

const DISTRIBUTION_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444', '#14b8a6', '#6366f1'];
const DISTRIBUTION_MIN_BODY_HEIGHT = 180;
const DISTRIBUTION_MAX_BODY_HEIGHT = 500;
const MERGE_NONE_VALUE = '__none__';

const getDistributionBodyHeight = (rowCount: number) => Math.min(
  DISTRIBUTION_MAX_BODY_HEIGHT,
  Math.max(DISTRIBUTION_MIN_BODY_HEIGHT, DISTRIBUTION_MIN_BODY_HEIGHT + Math.min(rowCount, 12) * 24),
);

const TaxonomySectionHeader = ({
  title,
  expanded,
  onToggle,
}: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
}) => (
  <button
    type="button"
    onClick={onToggle}
    aria-expanded={expanded}
    className={`flex w-full items-center justify-between border-b border-l-[3px] px-2 py-2 text-left transition-colors ${
      expanded
        ? 'border-b-neutral-200 border-l-blue-500 bg-blue-50/60 hover:bg-blue-100/70 dark:border-b-neutral-800 dark:border-l-blue-400 dark:bg-blue-950/30 dark:hover:bg-blue-900/40'
        : 'border-b-neutral-200 border-l-neutral-300 bg-neutral-100/80 hover:bg-neutral-200/80 dark:border-b-neutral-800 dark:border-l-neutral-700 dark:bg-neutral-900/70 dark:hover:bg-neutral-800/80'
    }`}
  >
    <span className={`text-xs font-black uppercase tracking-widest ${
      expanded ? 'text-blue-700 dark:text-blue-300' : 'text-neutral-700 dark:text-neutral-200'
    }`}>
      {title}
    </span>
    {expanded ? (
      <ChevronDown className="h-4 w-4 text-blue-600 dark:text-blue-300" />
    ) : (
      <ChevronRight className="h-4 w-4 text-neutral-400 dark:text-neutral-500" />
    )}
  </button>
);

const DistributionTable = ({
  rows,
  columns,
  onRowClick,
  selectedRowLabel,
}: {
  rows: DistributionRow[];
  columns: DistributionColumn[];
  onRowClick?: (row: DistributionRow) => void;
  selectedRowLabel?: string | null;
}) => (
  <div className="h-full overflow-auto custom-scrollbar">
    <table className="w-full min-w-[270px] text-left text-sm">
      <thead className="sticky top-0 z-10 bg-neutral-50 text-xs uppercase tracking-wider text-neutral-400 dark:bg-neutral-800/95">
        <tr>
          {columns.map((column) => (
            <th key={column.key} className={`px-2 py-2 font-black ${column.key === 'count' || column.key === 'share' ? 'text-right' : ''}`}>
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
        {rows.map((row, index) => (
          <tr
            key={`${row.group || 'row'}-${row.label}-${index}`}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
            aria-selected={selectedRowLabel === row.label}
            className={`hover:bg-blue-50/50 dark:hover:bg-blue-950/20 ${
              onRowClick ? 'cursor-pointer' : ''
            } ${selectedRowLabel === row.label ? 'bg-purple-50 dark:bg-purple-950/30' : ''}`}
          >
            {columns.map((column) => {
              const rawValue = row[column.key];
              const value = column.key === 'share'
                ? `${(row.share * 100).toFixed(1)}%`
                : column.key === 'count'
                  ? row.count.toLocaleString()
                  : String(rawValue ?? '—');
              return (
                <td key={column.key} className={`max-w-[130px] truncate px-2 py-2 text-neutral-600 dark:text-neutral-300 ${column.key === 'count' || column.key === 'share' ? 'text-right font-mono' : ''}`} title={value}>
                  {value}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const DistributionBarChart = ({ series }: { series: DistributionSeries[] }) => {
  const maxValue = Math.max(...series.map((item) => item.count), 1);
  return (
    <div className="flex h-full min-h-[180px] max-h-full items-center justify-center overflow-y-auto custom-scrollbar">
      <div className="w-[92%] max-w-[820px] -translate-x-[3%] space-y-3 pr-1">
        {series.map((item, index) => (
          <div key={`${item.label}-${index}`} className="grid grid-cols-[minmax(0,7rem)_1fr_auto] items-center gap-2 text-sm">
            <span className="truncate text-neutral-600 dark:text-neutral-300" title={item.label}>{item.label}</span>
            <div className="h-2 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${(item.count / maxValue) * 100}%`,
                  backgroundColor: item.color || DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
                }}
              />
            </div>
            <span className="w-10 text-right font-mono text-neutral-500 dark:text-neutral-400">{item.count.toLocaleString()}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

type AttributeDistributionDetails = Record<string, Record<string, number>>;

const AttributeGroupedBarChart = ({ detailsData }: { detailsData: AttributeDistributionDetails }) => {
  const attributes = Object.entries(detailsData || {}).filter(([, values]) => Object.keys(values || {}).length > 0);
  return (
    <div className="flex h-full min-h-[180px] max-h-full flex-col gap-4 overflow-y-auto custom-scrollbar pr-1">
      {attributes.map(([attributeName, values], attributeIndex) => {
        const entries = Object.entries(values).sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
        const total = entries.reduce((sum, [, count]) => sum + Number(count || 0), 0);
        return (
          <div key={attributeName} className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate font-bold text-neutral-700 dark:text-neutral-200" title={attributeName}>{attributeName}</span>
              <span className="shrink-0 font-mono text-neutral-400">{total.toLocaleString()}</span>
            </div>
            <div className="flex h-3 w-full overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
              {entries.map(([value, count], valueIndex) => (
                <div
                  key={value}
                  className="h-full min-w-px transition-all hover:brightness-110"
                  style={{
                    width: `${total > 0 ? (Number(count || 0) / total) * 100 : 0}%`,
                    backgroundColor: DISTRIBUTION_COLORS[(attributeIndex + valueIndex) % DISTRIBUTION_COLORS.length],
                  }}
                  title={`${attributeName}: ${value} (${count})`}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {entries.map(([value, count], valueIndex) => (
                <span key={value} className="flex max-w-[180px] items-center gap-1 text-xs text-neutral-500" title={`${value}: ${count}`}>
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: DISTRIBUTION_COLORS[(attributeIndex + valueIndex) % DISTRIBUTION_COLORS.length] }} />
                  <span className="truncate">{value}</span>
                  <span className="shrink-0 font-mono text-neutral-400">({count})</span>
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const DistributionPieChart = ({ series }: { series: DistributionSeries[] }) => {
  const sortedSeries = [...series].sort((a, b) => b.count - a.count);
  const visibleSeries = sortedSeries.length > 8
    ? [
        ...sortedSeries.slice(0, 7),
        { label: 'Other', count: sortedSeries.slice(7).reduce((sum, item) => sum + item.count, 0), color: '#94a3b8' },
      ]
    : sortedSeries;
  const total = visibleSeries.reduce((sum, item) => sum + item.count, 0);
  let cumulative = 0;
  const conicStops = visibleSeries.map((item, index) => {
    const start = cumulative;
    cumulative += total > 0 ? (item.count / total) * 100 : 0;
    return `${item.color || DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length]} ${start}% ${cumulative}%`;
  }).join(', ');

  if (!visibleSeries.length || total === 0) {
    return <div className="flex h-full items-center justify-center text-xs text-neutral-400">No data</div>;
  }

  return (
    <div className="flex h-full min-h-[180px] max-h-full items-center justify-center">
      <div className="flex w-[92%] max-w-[620px] -translate-x-[3%] items-center gap-4">
        <div className="h-32 w-32 shrink-0 rounded-full border-4 border-white shadow-sm dark:border-neutral-800" style={{ background: `conic-gradient(${conicStops})` }} />
        <div className="max-h-full min-w-0 flex-1 space-y-2 overflow-y-auto custom-scrollbar pr-1">
          {visibleSeries.map((item, index) => (
            <div key={`${item.label}-${index}`} className="flex items-center gap-2 text-sm">
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: item.color || DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length] }} />
              <span className="min-w-0 flex-1 truncate text-neutral-600 dark:text-neutral-300" title={item.label}>{item.label}</span>
              <span className="shrink-0 font-mono text-neutral-500">{item.count.toLocaleString()}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const AttributePieGrid = ({ detailsData }: { detailsData: AttributeDistributionDetails }) => {
  const attributes = Object.entries(detailsData || {}).filter(([, values]) => Object.keys(values || {}).length > 0);
  return (
    <div className="grid h-full min-h-[180px] max-h-full grid-cols-1 gap-3 overflow-y-auto custom-scrollbar pr-1 sm:grid-cols-2">
      {attributes.map(([attributeName, values], attributeIndex) => {
        const entries = Object.entries(values).sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
        const total = entries.reduce((sum, [, count]) => sum + Number(count || 0), 0);
        let cumulative = 0;
        const conicStops = entries.map(([value, count], valueIndex) => {
          const start = cumulative;
          cumulative += total > 0 ? (Number(count || 0) / total) * 100 : 0;
          return `${DISTRIBUTION_COLORS[(attributeIndex + valueIndex) % DISTRIBUTION_COLORS.length]} ${start}% ${cumulative}%`;
        }).join(', ');

        return (
          <div key={attributeName} className="flex min-h-[140px] items-center gap-3 rounded-lg border border-neutral-100 bg-neutral-50/60 p-3 dark:border-neutral-800 dark:bg-neutral-800/40">
            <div className="h-20 w-20 shrink-0 rounded-full border-2 border-white shadow-sm dark:border-neutral-700" style={{ background: `conic-gradient(${conicStops})` }} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-bold text-neutral-700 dark:text-neutral-200" title={attributeName}>{attributeName}</span>
                <span className="shrink-0 font-mono text-xs text-neutral-400">{total.toLocaleString()}</span>
              </div>
              <div className="max-h-20 space-y-1 overflow-y-auto custom-scrollbar pr-1">
                {entries.map(([value, count], valueIndex) => (
                  <div key={value} className="flex items-center gap-1.5 text-xs">
                    <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: DISTRIBUTION_COLORS[(attributeIndex + valueIndex) % DISTRIBUTION_COLORS.length] }} />
                    <span className="min-w-0 flex-1 truncate text-neutral-500" title={value}>{value}</span>
                    <span className="shrink-0 font-mono text-neutral-400">{count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

const DistributionHistogram = ({ series }: { series: DistributionSeries[] }) => {
  const maxValue = Math.max(...series.map((item) => item.count), 1);
  return (
    <div className="flex h-full min-h-[180px] max-h-full items-end gap-2 overflow-x-auto overflow-y-hidden custom-scrollbar border-b border-neutral-200 px-2 pb-1 dark:border-neutral-700">
      {series.map((item, index) => (
        <div key={`${item.label}-${index}`} className="group flex h-full min-w-[34px] flex-1 flex-col items-center justify-end gap-1">
          <span className="text-xs font-mono text-neutral-500 opacity-0 transition-opacity group-hover:opacity-100">{item.count.toLocaleString()}</span>
          <div
            className="w-full min-h-px rounded-t-sm transition-all group-hover:brightness-110"
            style={{
              height: `${(item.count / maxValue) * 100}%`,
              backgroundColor: item.color || DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
            }}
            title={`${item.label}: ${item.count}`}
          />
          <span className="max-w-14 truncate text-xs text-neutral-500" title={item.label}>{item.label}</span>
        </div>
      ))}
    </div>
  );
};

const DistributionPanel = ({
  rows,
  columns,
  series,
  includeHistogram = false,
  attributeDetails,
  onRowClick,
  selectedRowLabel,
}: {
  rows: DistributionRow[];
  columns: DistributionColumn[];
  series: DistributionSeries[];
  includeHistogram?: boolean;
  attributeDetails?: AttributeDistributionDetails;
  onRowClick?: (row: DistributionRow) => void;
  selectedRowLabel?: string | null;
}) => {
  const { t } = useTranslation();
  const [mode, setMode] = useState<DistributionViewMode>('table');
  const bodyHeight = getDistributionBodyHeight(rows.length);
  const modes = useMemo(() => ([
    { id: 'table' as const, label: t('taxonomyDashboard.tableView') },
    { id: 'bar' as const, label: t('taxonomyDashboard.barChartView') },
    { id: 'pie' as const, label: t('taxonomyDashboard.pieChartView') },
    ...(includeHistogram ? [{ id: 'histogram' as const, label: t('taxonomyDashboard.histogramView') }] : []),
  ]), [includeHistogram, t]);

  useEffect(() => {
    if (!modes.some((item) => item.id === mode)) setMode('table');
  }, [mode, modes]);

  const content = rows.length === 0 ? (
    <div className="flex h-full items-center justify-center text-sm text-neutral-400">{t('taxonomyDashboard.noData')}</div>
  ) : mode === 'table' ? (
    <DistributionTable
      rows={rows}
      columns={columns}
      onRowClick={onRowClick}
      selectedRowLabel={selectedRowLabel}
    />
  ) : mode === 'bar' ? (
    attributeDetails ? <AttributeGroupedBarChart detailsData={attributeDetails} /> : <DistributionBarChart series={series} />
  ) : mode === 'pie' ? (
    attributeDetails ? <AttributePieGrid detailsData={attributeDetails} /> : <DistributionPieChart series={series} />
  ) : (
    <DistributionHistogram series={series} />
  );

  return (
    <div
      className="flex max-h-[500px] overflow-hidden rounded-lg border border-neutral-200 dark:border-neutral-800"
      style={{ height: `${bodyHeight}px` }}
    >
      <nav className="w-[78px] shrink-0 border-r border-neutral-100 bg-neutral-50/70 p-1.5 dark:border-neutral-800 dark:bg-neutral-950/30">
        {modes.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setMode(id)}
            className={`mb-1 flex w-full items-center justify-center rounded-md px-1 py-2 text-xs font-bold transition-colors ${mode === id ? 'bg-white text-blue-600 shadow-sm ring-1 ring-neutral-200 dark:bg-neutral-800 dark:text-blue-400 dark:ring-neutral-700' : 'text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200'}`}
            aria-pressed={mode === id}
            title={label}
          >
            <span className="truncate">{label}</span>
          </button>
        ))}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 p-3">{content}</div>
    </div>
  );
};


// 1. 带 XY 坐标轴的直方图 (修复超宽数据遮挡，支持横向滚动)
const AxisBarChart = ({ data, title, xLabel, yLabel, colorClass, showValues = false }: any) => {
  const entries = Object.entries(data || {});
  if (entries.length === 0) return <div className="h-full flex items-center justify-center text-neutral-400">No data</div>;
  const maxVal = Math.max(...entries.map(e => e[1] as number), 1);
  
  return (
    <div className="flex flex-col h-64 w-full">
      <h5 className="text-[11px] font-bold text-neutral-600 dark:text-neutral-300 uppercase tracking-wider mb-4 shrink-0">{title}</h5>
      
      <div className="flex-1 flex min-h-0">
        {/* Y 轴 (固定在左侧不随之滚动) */}
        <div className="w-10 shrink-0 border-r-2 border-neutral-200 dark:border-neutral-700 flex flex-col justify-between items-end pr-2 text-[9px] text-neutral-500 pb-6 relative z-10 bg-white dark:bg-neutral-900">
          <span className="absolute -left-6 top-1/2 -translate-y-1/2 -rotate-90 text-[9px] font-bold tracking-widest whitespace-nowrap">{yLabel}</span>
          <span>{maxVal}</span>
          <span>{Math.round(maxVal / 2)}</span>
          <span>0</span>
        </div>
        
        {/* 柱状图展示区 (超过宽度时出现横向滚动条) */}
        <div className="flex-1 flex flex-col relative overflow-hidden">
           
           {/* 🌟 核心修复区：允许横向滚动 */}
           <div className="flex-1 overflow-x-auto overflow-y-hidden custom-scrollbar pb-1">
             <div className="h-full flex flex-col min-w-max px-2">
               
               {/* 柱子区域：靠左对齐并加入间距 */}
               <div className="flex-1 flex items-end justify-start gap-4 border-b-2 border-neutral-200 dark:border-neutral-700 px-2">
                 {entries.map(([k, v]: any) => (
                    // 🌟 修复：增加 max-w-[60px] 限制最大宽度，防止类别少时柱子变得过于粗大
                    <div key={k} className="flex-1 max-w-[60px] flex flex-col items-center justify-end group h-full relative min-w-[28px]">
                       <span className="text-[9px] font-mono text-neutral-600 dark:text-neutral-300 mb-1 opacity-0 group-hover:opacity-100 transition-opacity absolute -top-4">{v}</span>
                       <div className={`w-full ${colorClass} rounded-t-sm transition-all hover:brightness-110`} style={{ height: `${(v / maxVal) * 100}%` }} />
                    </div>
                 ))}
               </div>
               
               {/* X 轴刻度标签：与上方对齐 */}
               <div className="flex justify-start gap-4 pt-2 px-2">
                  {entries.map(([k, v]: any) => (
                     <div key={k} className="flex-1 max-w-[60px] min-w-[28px] text-center text-[8px] text-neutral-500" title={k}>
                       <div className="truncate">{k}</div>
                       {showValues && <div className="font-mono font-bold text-indigo-600 dark:text-indigo-400">{v}</div>}
                     </div>
                  ))}
              </div>
            </div>
           </div>

           {/* X 轴全局标题 (固定在底部正中央) */}
           <div className="text-center text-[9px] text-neutral-400 font-bold tracking-widest mt-2 shrink-0">{xLabel}</div>
        </div>
      </div>
    </div>
  );
};

// 2. Seaborn 风格的边缘直方联合分布图 (JointPlot Heatmap)
const JointPlotHeatmap = ({ matrix, title }: { matrix: number[][], title: string }) => {
  if (!matrix || matrix.length === 0) return <div className="h-full flex items-center justify-center text-neutral-400">No data</div>;
  const rows = matrix.length; const cols = matrix[0].length;
  const colSums = Array(cols).fill(0); const rowSums = Array(rows).fill(0);
  let maxVal = 0;
  for(let r=0; r<rows; r++) {
    for(let c=0; c<cols; c++) {
      colSums[c] += matrix[r][c]; rowSums[r] += matrix[r][c];
      if (matrix[r][c] > maxVal) maxVal = matrix[r][c];
    }
  }
  const maxColSum = Math.max(...colSums, 1); const maxRowSum = Math.max(...rowSums, 1);

  return (
    <div className="flex flex-col items-center w-full">
      <h5 className="text-[11px] font-bold text-neutral-600 dark:text-neutral-300 uppercase tracking-wider mb-2 w-full text-left">{title}</h5>
      <div className="flex flex-col gap-1">
        {/* 顶部边缘直方图 (X分布) */}
        <div className="flex items-end h-12 w-48 ml-7 gap-px">
          {colSums.map((val, i) => (
             <div key={i} className="flex-1 bg-teal-500/50 hover:bg-teal-500" style={{ height: `${(val/maxColSum)*100}%` }} title={`X-Bin ${i}: ${val}`}/>
          ))}
        </div>
        <div className="flex gap-1 h-48">
           {/* Y 轴刻度 */}
           <div className="w-6 flex flex-col justify-between items-end text-[9px] text-neutral-500 py-1 pr-1 border-r-2 border-neutral-200 dark:border-neutral-700">
              <span>0</span><span>0.5</span><span>1.0</span>
           </div>
           {/* 中心 KDE 热力图 */}
           <div className="w-48 h-48 grid grid-rows-10 grid-cols-10 gap-px bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 shadow-inner">
             {matrix.map((row, r) => row.map((val, c) => (
                <div key={`${r}-${c}`} style={{ opacity: val === 0 ? 0.02 : Math.max(0.15, val/maxVal) }} className="bg-orange-500 hover:ring-1 ring-black dark:ring-white z-10 cursor-crosshair" title={`X:${(c/10).toFixed(1)}~${((c+1)/10).toFixed(1)}\nY:${(r/10).toFixed(1)}~${((r+1)/10).toFixed(1)}\nCount: ${val}`}/>
             )))}
           </div>
           {/* 右侧边缘直方图 (Y分布) */}
           <div className="flex flex-col w-12 h-48 gap-px border-l-2 border-neutral-200 dark:border-neutral-700 pl-1">
             {rowSums.map((val, i) => (
                <div key={i} className="flex-1 bg-teal-500/50 hover:bg-teal-500" style={{ width: `${(val/maxRowSum)*100}%` }} title={`Y-Bin ${i}: ${val}`}/>
             ))}
           </div>
        </div>
        {/* X 轴刻度 */}
        <div className="flex justify-between w-48 ml-7 text-[9px] text-neutral-500 pt-1 border-t-2 border-neutral-200 dark:border-neutral-700">
           <span>0</span><span>0.5</span><span>1.0</span>
        </div>
      </div>
    </div>
  )
}

// 3. 饼图 + 条形图 联合展示器 (彻底修复自适应高度)
const ShapeDistribution = ({ data }: { data: Record<string, number> }) => {
   const entries = Object.entries(data || {});
   const total = entries.reduce((acc, [_, v]) => acc + (v as number), 0) || 1;
   const colors = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444', '#14b8a6', '#6366f1'];
   
   let cumulative = 0;
   const conicStops = entries.map(([k, v], i) => {
      const pct = ((v as number) / total) * 100;
      const start = cumulative; cumulative += pct;
      return `${colors[i % colors.length]} ${start}% ${cumulative}%`;
   }).join(', ');

   return (
      <div className="flex items-center gap-8 w-full py-2">
         {/* 饼图 */}
         <div className="w-28 h-28 rounded-full shadow-sm border border-neutral-100 dark:border-neutral-800 shrink-0" style={{ background: `conic-gradient(${conicStops})` }} />
         {/* 条形图 (自适应内容，最高允许 48 即 192px) */}
         <div className="flex-1 flex flex-col gap-2.5 max-h-48 overflow-y-auto custom-scrollbar pr-4">
            {entries.map(([k, v], i) => (
               <div key={k} className="flex items-center gap-3">
                  <div className="w-3 h-3 rounded shadow-sm shrink-0" style={{ backgroundColor: colors[i % colors.length] }} />
                  <span className="text-xs font-bold text-neutral-600 dark:text-neutral-300 w-24 capitalize truncate">{k}</span>
                  <div className="flex-1 h-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
                     <div className="h-full rounded-full transition-all" style={{ backgroundColor: colors[i % colors.length], width: `${((v as number)/total)*100}%` }} />
                  </div>
                  <span className="text-[10px] font-mono text-neutral-500 w-8 text-right">{v as number}</span>
               </div>
            ))}
         </div>
      </div>
   )
}

// 4. 合并后的属性看板：左侧所有累计条，右侧紧凑饼图矩阵 (🌟 独立分离 QA 质检指标, 饼图随容器完美自适应缩放)
// 4. 合并后的属性看板：左侧所有累计条，右侧紧凑饼图矩阵 (🌟 彻底修复高度自适应拉伸问题)
const CombinedAttributeView = ({ densityData, detailsData }: { densityData: Record<string, number>, detailsData: Record<string, Record<string, number>> }) => {
  const attributes = Object.keys(detailsData || {});
  if (attributes.length === 0 && (!densityData || Object.keys(densityData).length === 0)) return null;
  
  const colors = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444', '#14b8a6', '#6366f1'];

  const getConicGradient = (data: Record<string, number>) => {
    const entries = Object.entries(data);
    const total = entries.reduce((acc, [_, v]) => acc + (v as number), 0) || 1;
    let cumulative = 0;
    return entries.map(([_, v], i) => {
      const pct = ((v as number) / total) * 100;
      const start = cumulative; cumulative += pct;
      return `${colors[i % colors.length]} ${start}% ${cumulative}%`;
    }).join(', ');
  };

  return (
    // 🌟 核心修复 1：使用 items-start，绝对禁止左右两个盒子为了对齐而互相拉伸高度！
    <div className="flex flex-col xl:flex-row gap-5 w-full items-start animate-in fade-in">
      
      {/* ================= 左侧：条形图列表 ================= */}
      <div className="w-full xl:w-1/2 flex flex-col bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm">
        <h4 className="text-[10px] font-black uppercase text-neutral-400 tracking-wider mb-4 border-b border-neutral-100 dark:border-neutral-800 pb-2 shrink-0">
          Attribute Values Distribution
        </h4>
        
        {/* 🌟 核心修复 2：去掉 min-h，只保留 max-h。内容少时自动收缩，内容多时出现滚动条 */}
        <div className="overflow-y-auto custom-scrollbar pr-2 max-h-[300px]">
          
          {/* QA 质检卡片 (如果有密度数据才显示) */}
          {densityData && Object.keys(densityData).length > 0 && (
            <div className="mb-6 p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 rounded-lg shadow-sm">
              <div className="flex justify-between items-center mb-3">
                <span className="text-[11px] font-bold text-amber-700 dark:text-amber-500 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4"/> Annotation Completeness
                </span>
                <span className="text-[9px] bg-amber-200 dark:bg-amber-800/60 text-amber-800 dark:text-amber-400 px-1.5 py-0.5 rounded uppercase font-black tracking-widest shadow-sm">
                  QA Metric
                </span>
              </div>
              <div className="flex h-5 w-full rounded overflow-hidden shadow-inner bg-amber-100 dark:bg-neutral-900">
                {Object.entries(densityData).map(([k, v], i) => {
                  const total = Object.values(densityData).reduce((a: number, b: any) => a + (b as number), 0) || 1;
                  return <div key={k} style={{ width: `${((v as number)/total)*100}%`, backgroundColor: colors[i % colors.length] }} title={`${k} attrs: ${v}`} className="h-full hover:brightness-110 transition-all border-r border-white/20 dark:border-black/20 last:border-0 cursor-crosshair" />
                })}
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1.5">
                {Object.entries(densityData).map(([k, v], i) => (
                  <div key={k} className="flex items-center gap-1.5 text-[10px] text-amber-700/80 dark:text-amber-500/80 font-medium">
                    <div className="w-2.5 h-2.5 rounded-sm shadow-sm" style={{ backgroundColor: colors[i % colors.length] }} />
                    <span>{k} attrs <span className="font-mono opacity-60">({v})</span></span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 业务属性的值分布 */}
          {densityData && Object.keys(densityData).length > 0 && (
             <h5 className="text-[9px] font-black uppercase text-neutral-400 tracking-widest mb-3 flex items-center gap-2">
               <Tags className="w-3 h-3"/> Semantic Attributes
             </h5>
          )}

          <div className="space-y-5">
            {attributes.map((attrName) => {
              const entries = Object.entries(detailsData[attrName] || {});
              const total = entries.reduce((acc, [_, v]) => acc + (v as number), 0) || 1;
              if (entries.length === 0) return null;
              
              return (
                <div key={attrName} className="flex flex-col gap-1.5">
                  <div className="flex justify-between items-end">
                    <span className="text-xs font-bold text-neutral-700 dark:text-neutral-300">{attrName}</span>
                    <span className="text-[9px] text-neutral-400 font-mono">{total} tags</span>
                  </div>
                  <div className="flex h-5 w-full rounded overflow-hidden shadow-inner bg-neutral-100 dark:bg-neutral-800">
                    {entries.map(([k, v], i) => (
                      <div key={k} style={{ width: `${((v as number)/total)*100}%`, backgroundColor: colors[i % colors.length] }} title={`${k}: ${v}`} className="h-full hover:brightness-110 transition-all border-r border-white/20 dark:border-black/20 last:border-0 cursor-crosshair" />
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-0.5">
                    {entries.map(([k, v], i) => (
                      <div key={k} className="flex items-center gap-1.5 text-[9px] text-neutral-500">
                        <div className="w-2.5 h-2.5 rounded-sm shadow-sm" style={{ backgroundColor: colors[i % colors.length] }} />
                        <span className="truncate max-w-[80px]" title={k}>{k}</span> <span className="font-mono text-neutral-400">({v})</span>
                      </div>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* ================= 右侧：饼图矩阵 ================= */}
      <div className="w-full xl:w-1/2 flex flex-col bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm">
        <h4 className="text-[10px] font-black uppercase text-neutral-400 tracking-wider mb-4 border-b border-neutral-100 dark:border-neutral-800 pb-2 shrink-0">
          Proportions Summary (Pies)
        </h4>
        
        {/* 🌟 核心修复 3：移除饼图区的 min-h，同步为 max-h-[300px] */}
        <div className="overflow-y-auto custom-scrollbar max-h-[300px] pr-2">
          
          {densityData && Object.keys(densityData).length > 0 && (
            <div className="flex items-center gap-4 p-3 mb-4 bg-amber-50 dark:bg-amber-950/20 rounded-xl border border-amber-200 dark:border-amber-800/50 shadow-sm">
              <div className="w-12 h-12 rounded-full shadow-sm border-2 border-white dark:border-neutral-800 shrink-0" style={{ background: `conic-gradient(${getConicGradient(densityData)})` }} />
              <div className="flex flex-col">
                <div className="flex items-center gap-2 mb-0.5">
                  <span className="text-[10px] font-black text-amber-700 dark:text-amber-500 uppercase tracking-widest">Tags Per Object</span>
                  <span className="text-[8px] bg-amber-200 dark:bg-amber-800/60 text-amber-800 dark:text-amber-400 px-1 rounded font-bold">QA</span>
                </div>
                <span className="text-[9px] text-amber-600/70 dark:text-amber-500/70 leading-tight pr-2">
                  Inspect if objects are missing mandatory tags.
                </span>
              </div>
            </div>
          )}

          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))' }}>
            {attributes.map((attrName) => {
              if (Object.keys(detailsData[attrName] || {}).length === 0) return null;
              return (
                <div key={attrName} className="flex flex-col items-center justify-between p-4 bg-neutral-50 dark:bg-neutral-800/40 rounded-xl border border-neutral-200 dark:border-neutral-700 hover:border-blue-300 dark:hover:border-blue-700 hover:shadow-md transition-all aspect-square">
                  <span className="text-[10px] font-black text-neutral-600 dark:text-neutral-300 uppercase tracking-widest truncate w-full text-center px-1 mb-2" title={attrName}>{attrName}</span>
                  <div className="w-[80%] aspect-square rounded-full shadow-sm border-[3px] border-white dark:border-neutral-600 shrink-0" style={{ background: `conic-gradient(${getConicGradient(detailsData[attrName])})` }} />
                </div>
              );
            })}
          </div>
          
        </div>
      </div>

    </div>
  );
};

// 🌟 新增：提取高复用的统一属性包裹卡片 (Wrapper)
const AttributeAnalysisCard = ({ title, icon: Icon, totalTags, densityData, detailsData, variant = "default", emptyMsg }: any) => {
  // 防御性空数据校验
  if (!detailsData || Object.values(detailsData)[0] === undefined || Object.keys(Object.values(detailsData)[0] as any).length === 0) {
     return (
       <div className="h-48 flex flex-col items-center justify-center text-neutral-400 opacity-50 bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl shadow-sm">
         <Tags className="w-10 h-10 mb-3 opacity-30" />
         <p className="text-xs font-bold">{emptyMsg || `No data found for '${title}'`}</p>
       </div>
     );
  }

  const isPurple = variant === "purple";
  const isClass = variant === "class";

  return (
    <div className={`bg-white dark:bg-neutral-950 border ${isPurple ? 'border-purple-200 dark:border-purple-900/50 border-2 shadow-md' : 'border-neutral-200 dark:border-neutral-800 shadow-sm'} rounded-xl p-5 relative overflow-hidden animate-in fade-in`}>
      
      {/* 紫色模式的侧边高亮条 */}
      {isPurple && <div className="absolute top-0 left-0 w-1.5 h-full bg-purple-500" />}
      
      {/* 统一的头部设计 */}
      <div className={`flex items-center gap-3 mb-5 pb-3 border-b ${isPurple ? 'border-purple-100 dark:border-purple-900/30' : 'border-neutral-100 dark:border-neutral-800'}`}>
        
        {/* 如果是单类模式，Icon 传进来的是颜色 Hex 代码 */}
        {isClass && typeof Icon === 'string' && (
          <div className="w-3.5 h-3.5 rounded shadow-sm border border-black/10 shrink-0" style={{ backgroundColor: Icon }} />
        )}
        {/* 常规模式传入的是 React 组件图标 */}
        {!isClass && typeof Icon !== 'string' && Icon && (
          <Icon className={`w-4 h-4 shrink-0 ${isPurple ? 'text-purple-600' : 'text-neutral-500'}`} />
        )}
        
        <h4 className={`text-sm font-black uppercase tracking-widest ${isPurple ? 'text-purple-700 dark:text-purple-400' : 'text-neutral-700 dark:text-neutral-200'}`}>
          {title}
        </h4>
        
        {totalTags !== undefined && (
          <span className={`ml-auto text-[10px] font-mono font-bold px-2 py-0.5 rounded uppercase tracking-wider ${isPurple ? 'text-purple-600 dark:text-purple-300 bg-purple-50 dark:bg-purple-900/40' : 'text-neutral-500 bg-neutral-100 dark:bg-neutral-800'}`}>
            {isClass ? 'Tags: ' : 'Total Tags: '} {totalTags}
          </span>
        )}
      </div>
      
      {/* 渲染自适应的高度数据流 */}
      <CombinedAttributeView densityData={densityData} detailsData={detailsData} />
    </div>
  );
};
type PreviewPoint = { x: number; y: number };
type PreviewObject = {
  id: string;
  label: string;
  type: string;
  points: PreviewPoint[];
  sourceIndex: number;
};

type PreviewDimensions = {
  width: number;
  height: number;
};

type PreviewLoadResult = {
  objects: PreviewObject[];
  dimensions: PreviewDimensions | null;
};

const normalizePreviewShapeType = (type?: string) => {
  const value = String(type || 'bbox').toLowerCase();
  if (value === 'rectangle') return 'bbox';
  if (value === 'linestrip') return 'line';
  return value;
};

const shapeToPreviewObject = (shape: any, index: number): PreviewObject => ({
  id: shape.id || shape.group_id || `object-${index + 1}`,
  label: shape.label || '',
  type: normalizePreviewShapeType(shape.shape_type || shape.type),
  sourceIndex: index,
  points: (shape.points || []).map((p: any) => ({
    x: Number(p?.[0] ?? p?.x ?? 0),
    y: Number(p?.[1] ?? p?.y ?? 0),
  })),
});

const getPreviewDimensionsFromAnnotation = (data: any): PreviewDimensions | null => {
  const width = Number(data?.imageWidth);
  const height = Number(data?.imageHeight);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { width, height };
};

const getPreviewObjectBounds = (obj: PreviewObject) => {
  if (!obj.points.length) return null;
  const xs = obj.points.map(p => p.x);
  const ys = obj.points.map(p => p.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
};

const formatPreviewNumber = (value: number) => Number(value.toFixed(2));

const findMatchingSceneStem = (sceneStems: string[], target?: string | null) => {
  if (!target) return null;
  return sceneStems.find((candidate) => candidate === target)
    || sceneStems.find((candidate) => candidate.startsWith(target) || target.startsWith(candidate))
    || null;
};

const normalizeAttributeValue = (value: unknown) => {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized || null;
};

const getPreviewViewBox = (
  obj: PreviewObject | undefined,
  dimensions: { width: number; height: number }
) => {
  const imageWidth = Math.max(Number(dimensions.width) || 1, 1);
  const imageHeight = Math.max(Number(dimensions.height) || 1, 1);
  const fullViewBox = `0 0 ${imageWidth} ${imageHeight}`;
  if (!obj) return fullViewBox;

  const bounds = getPreviewObjectBounds(obj);
  if (!bounds) return fullViewBox;

  const objectWidth = Math.max(bounds.maxX - bounds.minX, 4);
  const objectHeight = Math.max(bounds.maxY - bounds.minY, 4);
  const padding = Math.max(Math.max(objectWidth, objectHeight) * 0.8, Math.min(imageWidth, imageHeight) * 0.03, 24);

  let viewWidth = Math.max(objectWidth + padding * 2, imageWidth * 0.08, 64);
  let viewHeight = Math.max(objectHeight + padding * 2, imageHeight * 0.08, 64);
  const imageAspect = imageWidth / imageHeight;
  const viewAspect = viewWidth / viewHeight;

  if (viewAspect > imageAspect) {
    viewHeight = viewWidth / imageAspect;
  } else {
    viewWidth = viewHeight * imageAspect;
  }

  viewWidth = Math.min(viewWidth, imageWidth);
  viewHeight = Math.min(viewHeight, imageHeight);

  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  const x = Math.min(Math.max(centerX - viewWidth / 2, 0), imageWidth - viewWidth);
  const y = Math.min(Math.max(centerY - viewHeight / 2, 0), imageHeight - viewHeight);

  return `${formatPreviewNumber(x)} ${formatPreviewNumber(y)} ${formatPreviewNumber(viewWidth)} ${formatPreviewNumber(viewHeight)}`;
};

const mapObjectToView = (obj: PreviewObject, view: any) => {
  if (!view || view.isMain) return obj;
  const { offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1 } = view.transform || {};
  const sx = scaleX || 1;
  const sy = scaleY || scaleX || 1;
  return {
    ...obj,
    points: obj.points.map(p => ({
      x: (p.x - offsetX) / sx,
      y: (p.y - offsetY) / sy,
    })),
  };
};

const PreviewOverlayShape = ({
  obj,
  index,
  color,
  active,
  dimmed,
}: {
  key?: React.Key;
  obj: PreviewObject;
  index: number;
  color: string;
  active: boolean;
  dimmed: boolean;
}) => {
  if (!obj.points.length) return null;
  const strokeWidth = active ? 3 : 2;
  const opacity = dimmed ? 0.22 : 0.95;
  const bounds = getPreviewObjectBounds(obj);
  const labelX = bounds ? bounds.minX : obj.points[0].x;
  const labelY = bounds ? Math.max(16, bounds.minY - 4) : obj.points[0].y;

  let geometry: React.ReactNode = null;
  if (obj.type === 'bbox' && obj.points.length >= 2) {
    const [p1, p2] = obj.points;
    const x = Math.min(p1.x, p2.x);
    const y = Math.min(p1.y, p2.y);
    const w = Math.abs(p2.x - p1.x);
    const h = Math.abs(p2.y - p1.y);
    geometry = <rect x={x} y={y} width={w} height={h} rx={2} fill={`${color}24`} stroke={color} strokeWidth={strokeWidth} />;
  } else if ((obj.type === 'ellipse' || obj.type === 'circle') && obj.points.length >= 2) {
    const [p1, p2] = obj.points;
    const x = Math.min(p1.x, p2.x);
    const y = Math.min(p1.y, p2.y);
    const w = Math.abs(p2.x - p1.x);
    const h = Math.abs(p2.y - p1.y);
    geometry = <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={obj.type === 'circle' ? w / 2 : h / 2} fill={`${color}20`} stroke={color} strokeWidth={strokeWidth} />;
  } else if (obj.type === 'point') {
    const p = obj.points[0];
    geometry = <circle cx={p.x} cy={p.y} r={6} fill={`${color}cc`} stroke="#fff" strokeWidth={2} />;
  } else if (obj.type === 'line') {
    geometry = <polyline points={obj.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />;
  } else {
    geometry = <polygon points={obj.points.map(p => `${p.x},${p.y}`).join(' ')} fill={`${color}24`} stroke={color} strokeWidth={strokeWidth} strokeLinejoin="round" />;
  }

  return (
    <g opacity={opacity}>
      {geometry}
      <rect x={labelX} y={labelY - 14} width={24} height={14} rx={3} fill={active ? color : '#111827'} opacity={0.9} />
      <text x={labelX + 12} y={labelY - 3} textAnchor="middle" fontSize={10} fontWeight={800} fill="#fff">
        {index + 1}
      </text>
    </g>
  );
};

type PreviewValueOption = {
  value: string;
  objectCount: number;
  sceneCount: number;
};

const buildAttributeValueReplacements = (oldOptions: string[], newOptions: string[]) => {
  const replacements: Record<string, string> = {};
  const commonPairs: Array<[number, number]> = [];
  const lcs: number[][] = Array.from(
    { length: oldOptions.length + 1 },
    () => Array(newOptions.length + 1).fill(0),
  );

  for (let oldIndex = oldOptions.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newOptions.length - 1; newIndex >= 0; newIndex -= 1) {
      lcs[oldIndex][newIndex] = oldOptions[oldIndex] === newOptions[newIndex]
        ? lcs[oldIndex + 1][newIndex + 1] + 1
        : Math.max(lcs[oldIndex + 1][newIndex], lcs[oldIndex][newIndex + 1]);
    }
  }

  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldOptions.length && newIndex < newOptions.length) {
    if (oldOptions[oldIndex] === newOptions[newIndex]) {
      commonPairs.push([oldIndex, newIndex]);
      oldIndex += 1;
      newIndex += 1;
    } else if (lcs[oldIndex + 1][newIndex] >= lcs[oldIndex][newIndex + 1]) {
      oldIndex += 1;
    } else {
      newIndex += 1;
    }
  }

  const addReplacementSegment = (oldStart: number, oldEnd: number, newStart: number, newEnd: number) => {
    const oldSegment = oldOptions.slice(oldStart, oldEnd);
    const newSegment = newOptions.slice(newStart, newEnd);
    if (oldSegment.length !== newSegment.length) return;

    oldSegment.forEach((oldValue, index) => {
      const newValue = newSegment[index];
      if (oldValue !== newValue && !Object.prototype.hasOwnProperty.call(replacements, oldValue)) {
        replacements[oldValue] = newValue;
      }
    });
  };

  let previousOldIndex = 0;
  let previousNewIndex = 0;
  commonPairs.forEach(([commonOldIndex, commonNewIndex]) => {
    addReplacementSegment(previousOldIndex, commonOldIndex, previousNewIndex, commonNewIndex);
    previousOldIndex = commonOldIndex + 1;
    previousNewIndex = commonNewIndex + 1;
  });
  addReplacementSegment(previousOldIndex, oldOptions.length, previousNewIndex, newOptions.length);

  return replacements;
};

interface ScenePreviewPanelProps {
  sceneStems: string[];
  sceneSelectionKey: string;
  previewCounts: Record<string, number>;
  previewStem: string | null;
  onPreviewStemChange: (stem: string) => void;
  onOpenScene: (stem: string) => void;
  views: any[];
  previewView: any;
  onPreviewViewChange: (viewId: string) => void;
  previewLoading: boolean;
  previewError: string;
  previewImageUrl: string;
  previewDimensions: { width: number; height: number };
  previewDisplayObjects: PreviewObject[];
  previewViewBox: string;
  previewObjectIndex: number | null;
  onPreviewObjectChange: (index: number | null) => void;
  onOpenPreviewObject: (index: number) => void;
  color: string;
}

const ScenePreviewPanel = ({
  sceneStems,
  sceneSelectionKey,
  previewCounts,
  previewStem,
  onPreviewStemChange,
  onOpenScene,
  views,
  previewView,
  onPreviewViewChange,
  previewLoading,
  previewError,
  previewImageUrl,
  previewDimensions,
  previewDisplayObjects,
  previewViewBox,
  previewObjectIndex,
  onPreviewObjectChange,
  onOpenPreviewObject,
  color,
}: ScenePreviewPanelProps) => {
  const { t } = useTranslation();
  const sceneListRef = useRef<HTMLDivElement>(null);
  const shouldScrollOnMountRef = useRef(true);
  const previousSceneListKeyRef = useRef<string | null>(null);
  const previousSceneSelectionKeyRef = useRef<string | null>(null);
  const sceneListKey = sceneStems.join('|');

  useEffect(() => {
    const sceneListChanged = previousSceneListKeyRef.current !== sceneListKey;
    const selectionContextChanged = previousSceneSelectionKeyRef.current !== sceneSelectionKey;
    previousSceneListKeyRef.current = sceneListKey;
    previousSceneSelectionKeyRef.current = sceneSelectionKey;

    if (
      (!shouldScrollOnMountRef.current && !sceneListChanged && !selectionContextChanged)
      || !previewStem
      || !sceneListRef.current
    ) return;

    const target = Array.from(
      sceneListRef.current.querySelectorAll('[data-scene-stem]')
    ).find((element) => (element as HTMLElement).dataset.sceneStem === previewStem) as HTMLElement | undefined;

    if (target) {
      // Scroll only the Scenes Involved container. `scrollIntoView` can also
      // scroll the outer taxonomy page, which makes the preview/statistics
      // cards jump whenever an attribute value changes.
      const container = sceneListRef.current;
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextScrollTop = container.scrollTop + (targetRect.top - containerRect.top) - 4;
      container.scrollTop = Math.max(0, nextScrollTop);
      shouldScrollOnMountRef.current = false;
    }
  }, [previewStem, sceneListKey, sceneSelectionKey]);

  return (
    <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl shadow-sm flex flex-row overflow-hidden h-[480px]">
      <div className="flex h-full w-[30%] min-w-[220px] max-w-[360px] shrink-0 flex-col border-r border-neutral-100 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex shrink-0 items-center justify-between border-b border-neutral-100 px-5 py-4 dark:border-neutral-800">
          <h3 className="text-[11px] font-black uppercase tracking-widest text-neutral-600 dark:text-neutral-300">
            {t('taxonomyDashboard.scenesInvolved')}
          </h3>
          <span className="shrink-0 rounded bg-neutral-100 px-2 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-neutral-800">
            {sceneStems.length || 0} {t('taxonomyDashboard.files')}
          </span>
        </div>

        <div ref={sceneListRef} className="min-h-0 flex-1 overflow-y-auto p-2 custom-scrollbar">
          <div className="flex flex-col gap-1">
          {sceneStems.map((stem) => {
            const isSelected = previewStem === stem;
            const objectCount = previewCounts[stem];
            return (
              <button
                key={stem}
                type="button"
                data-scene-stem={stem}
                onClick={() => onPreviewStemChange(stem)}
                onDoubleClick={() => onOpenScene(stem)}
                title={t('taxonomyDashboard.tipClickPreview')}
                className={`group w-full flex items-center justify-between p-2 rounded-lg text-left cursor-pointer transition-all border ${
                  isSelected
                    ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800'
                    : 'border-transparent hover:bg-blue-50 dark:hover:bg-blue-900/20 hover:border-blue-100 dark:hover:border-blue-800'
                }`}
              >
                <span className={`flex items-center gap-2 min-w-0 text-xs font-medium truncate ${isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-neutral-600 dark:text-neutral-400'}`}>
                  <span className={`w-1 h-1 rounded-full bg-blue-400 transition-opacity shrink-0 ${isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
                  {stem}
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500">
                    {objectCount ?? '-'}
                  </span>
                  <ArrowRight className="w-3 h-3 text-blue-400 opacity-0 group-hover:opacity-100 -translate-x-2 group-hover:translate-x-0 transition-all" />
                </span>
              </button>
            );
          })}

          {sceneStems.length === 0 && (
            <div className="py-7 text-center text-neutral-400 text-xs italic">
              {t('taxonomyDashboard.noScenesForAttributeValue', 'No scenes found for this attribute value.')}
            </div>
          )}
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col bg-neutral-50/40 dark:bg-neutral-950/30">
        <div className="px-3 py-2 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0">
          <div className="text-[10px] font-black uppercase tracking-widest text-neutral-500">
            {t('taxonomyDashboard.preview')}
          </div>
          <div className="flex gap-1 overflow-x-auto custom-scrollbar">
            {(views || []).map((view: any, idx: number) => (
              <button
                key={view.id}
                type="button"
                onClick={() => onPreviewViewChange(view.id)}
                className={`px-2 py-1 rounded text-[9px] font-bold whitespace-nowrap transition-colors ${
                  previewView?.id === view.id
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-neutral-900 text-neutral-500 border border-neutral-200 dark:border-neutral-800 hover:text-blue-600'
                }`}
              >
                {view.isMain ? t('view.mainView') : `${t('view.augView')} ${idx}`}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 min-h-0 flex">
          <div className="flex-1 min-w-0 relative bg-neutral-100 dark:bg-neutral-950 flex items-center justify-center">
            {!previewStem ? (
              <div className="text-xs text-neutral-400 text-center px-4">{t('taxonomyDashboard.previewSelectScene')}</div>
            ) : previewLoading ? (
              <div className="flex items-center gap-2 text-xs text-neutral-400"><Loader2 className="w-4 h-4 animate-spin" /> {t('common.loading')}</div>
            ) : previewError ? (
              <div className="text-xs text-red-500 text-center px-4">{previewError}</div>
            ) : previewImageUrl ? (
              <>
                <svg
                  className="absolute inset-0 w-full h-full pointer-events-none transition-all duration-200 ease-out"
                  viewBox={previewViewBox}
                  preserveAspectRatio="xMidYMid meet"
                >
                  <image
                    href={previewImageUrl}
                    x={0}
                    y={0}
                    width={previewDimensions.width}
                    height={previewDimensions.height}
                    preserveAspectRatio="none"
                  />
                  {previewDisplayObjects.map((obj, index) => (
                    <PreviewOverlayShape
                      key={`${obj.id}-${index}`}
                      obj={obj}
                      index={index}
                      color={color}
                      active={previewObjectIndex === index}
                      dimmed={previewObjectIndex !== null && previewObjectIndex !== index}
                    />
                  ))}
                </svg>
                {previewDisplayObjects.length === 0 && (
                  <div className="absolute inset-x-3 bottom-3 rounded bg-white/90 dark:bg-neutral-900/90 border border-neutral-200 dark:border-neutral-800 px-3 py-2 text-[10px] text-neutral-500 text-center">
                    {t('taxonomyDashboard.previewNoObjects')}
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-neutral-400 text-center px-4">{t('taxonomyDashboard.previewUnavailable')}</div>
            )}
          </div>

          <div className="w-16 border-l border-neutral-100 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-1.5 flex flex-col gap-1 overflow-y-auto custom-scrollbar">
            <button
              type="button"
              onClick={() => onPreviewObjectChange(null)}
              className={`h-7 rounded text-[9px] font-black uppercase transition-colors ${
                previewObjectIndex === null ? 'bg-blue-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500 hover:text-blue-600'
              }`}
            >
              {t('taxonomyDashboard.previewFull')}
            </button>
            {previewDisplayObjects.map((obj, index) => (
              <button
                key={`${obj.id}-${index}`}
                type="button"
                onClick={() => onPreviewObjectChange(index)}
                onDoubleClick={() => onOpenPreviewObject(index)}
                className={`h-7 rounded text-[9px] font-bold transition-colors ${
                  previewObjectIndex === index ? 'bg-blue-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500 hover:text-blue-600'
                }`}
                title={`${index + 1}: ${obj.type}`}
              >
                #{index + 1}
              </button>
            ))}
          </div>
        </div>

        <div className="px-3 py-1.5 border-t border-neutral-100 dark:border-neutral-800 text-[9px] text-neutral-400 font-mono truncate shrink-0">
          {previewStem
            ? `${previewStem} | ${previewDisplayObjects.length} ${t('taxonomyDashboard.objects')}`
            : t('taxonomyDashboard.tipClickPreview')}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 🌟 主页面组件
// ============================================================================
export function TaxonomyDashboard({ onClose, onCacheTimestampChange }: TaxonomyDashboardProps = {}) {
  const { t } = useTranslation();
  const { 
    taxonomyClasses, addTaxonomyClass, updateTaxonomyClass, deleteTaxonomyClass, mergeTaxonomyClasses,
    taxonomyAttributes = [], addTaxonomyAttribute, upsertTaxonomyAttributes, updateTaxonomyAttribute, deleteTaxonomyAttribute,
    annotations = [], folders, views, sceneGroups, projectMetaPath, projectName, setCurrentStem, setActiveModule, classOrder, setClassOrder, attributeOrder, setAttributeOrder,
    activeAnnotationId = null, selectedAnnotationIds = [],
    mergeTaxonomyClassesWithAttributes, stems, workspacePath, labelFolders = [], setPendingAnnotationFocus
  } = useStore() as any;

  const secondaryLabelFolderPaths = useMemo(
    () => getSecondaryLabelFolderPaths(labelFolders, workspacePath),
    [labelFolders, workspacePath],
  );
  const [labelIndexProgress, setLabelIndexProgress] = useState({ current: 0, total: 0 });
  const labelIndexProgressTickRef = useRef(0);
  const handleLabelIndexProgress = useCallback((current: number, total: number) => {
    labelIndexProgressTickRef.current += 1;
    if (current < total && labelIndexProgressTickRef.current % 8 !== 0) return;
    setLabelIndexProgress({ current, total });
  }, []);
  const secondaryLabelFolderIndex = useLabelFoldersIndex(secondaryLabelFolderPaths, stems, handleLabelIndexProgress);
  const aggregateAnnotations = useMemo(() => {
    if (!secondaryLabelFolderIndex.ready) return annotations;
    const byStem = new Map<string, Annotation[]>();
    annotations.forEach((annotation: Annotation) => {
      const current = byStem.get(annotation.stem) || [];
      current.push(annotation);
      byStem.set(annotation.stem, current);
    });
    secondaryLabelFolderIndex.objects?.forEach((folderAnnotations, stem) => {
      byStem.set(stem, [...(byStem.get(stem) || []), ...folderAnnotations]);
    });
    return Array.from(byStem.values()).flat();
  }, [annotations, secondaryLabelFolderIndex.objects, secondaryLabelFolderIndex.ready]);

  const openDialog = useDialogStore((s) => s.openDialog);
  const taxonomyViewStateKey = useMemo(
    () => getTaxonomyViewStateKey(projectMetaPath, workspacePath, projectName, labelFolders),
    [labelFolders, projectMetaPath, projectName, workspacePath],
  );
  const [restoredViewStateKey, setRestoredViewStateKey] = useState<string | null>(null);
  const restoredPreviewStemRef = useRef<string | null>(null);
  const previousPreviewStemRef = useRef<string | null>(null);
  const restoredAttributeValueRef = useRef<string | null>(null);
  const restoredAttributeIdRef = useRef<string | null>(null);
  const latestViewStateRef = useRef<TaxonomyDashboardViewState | null>(null);
  const [activeTab, setActiveTab] = useState<TaxonomyDashboardTab>('overview');
  const [leftNavCollapsed, setLeftNavCollapsed] = useState(false);
  const [annotationTableOverlap, setAnnotationTableOverlap] = useState<AnnotationTableOverlapState>({
    active: false,
    mode: 'ios',
    threshold: 80,
  });
  const [annotationTableReloadToken, setAnnotationTableReloadToken] = useState(0);
  const [annotationTableLoading, setAnnotationTableLoading] = useState(false);
  const handleAnnotationTableLoaded = useCallback(() => {
    setAnnotationTableLoading(false);
  }, []);

  useEffect(() => {
    if (activeTab !== 'annotationTable') setAnnotationTableLoading(false);
  }, [activeTab]);
  const [selectedClassId, setSelectedClassId] = useState<string | null>(null);
  const [selectedAttributeId, setSelectedAttributeId] = useState<string | null>(null);
  const [selectedAttributeValue, setSelectedAttributeValue] = useState<string | null>(null);
  const [expanded, setExpanded] = useState({ taxonomy: true, classes: true, attributes: true });
  const [detailSectionsExpanded, setDetailSectionsExpanded] = useState({ browse: true, statistics: false });
  const [statsStatus, setStatsStatus] = useState<'idle' | 'loading' | 'done'>('idle');
  const [statsData, setStatsData] = useState<any>(null); 
  const statsSourceRef = useRef<string>('');
  const taxonomyLabelSource = useStore((s) => s.taxonomyLabelSource);
  const statsRequestIdRef = useRef(0);
  const attributeEditRestoreRef = useRef<{ value: string | null } | null>(null);
  const [activeShapeTab, setActiveShapeTab] = useState<'bbox' | 'polygon'>('polygon'); // Overview 下方的 Shape Tab
  const [overviewDistributionTab, setOverviewDistributionTab] = useState<OverviewDistributionTab>('shape');
  const [activeClassShapeTab, setActiveClassShapeTab] = useState<string>('polygon'); // 🌟 新增：单类别的 Shape 切换状态
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingProgress, setProcessingProgress] = useState<TaxonomyProcessingProgress | null>(null);
  const processingOperationKeyRef = useRef(0);
  const taxonomyOperationStartTimeRef = useRef<string | null>(null);
  const taxonomyOperationNameRef = useRef<string | null>(null);
  const taxonomyInitializationKeyRef = useRef<string | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string>(MERGE_NONE_VALUE);
  const [renameValue, setRenameValue] = useState('');
  const [attributeRenameValue, setAttributeRenameValue] = useState('');
  const [isRenamingClass, setIsRenamingClass] = useState(false);
  const [isRenamingAttribute, setIsRenamingAttribute] = useState(false);
  const [showClassDeleteConfirm, setShowClassDeleteConfirm] = useState(false);
  const initRef = useRef(false);
  const activeClass = taxonomyClasses.find((c: any) => c.id === selectedClassId);
  const activeAttribute = taxonomyAttributes.find((a: any) => a.id === selectedAttributeId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const classSceneListRef = useRef<HTMLDivElement>(null);
  const shouldScrollClassSceneOnMountRef = useRef(true);
  const [deleteStage, setDeleteStage] = useState<0 | 1 | 2>(0); 
  const [attrDraft, setAttrDraft] = useState<{options: string[], defaultValue: string} | null>(null);
  const [attributeValueMerges, setAttributeValueMerges] = useState<Record<string, string>>({});
  const [attributeValueMergeSource, setAttributeValueMergeSource] = useState<string | null>(null);
  const attributeValueMappingGridRef = useRef<HTMLDivElement>(null);
  const attributeValueSourceListRef = useRef<HTMLDivElement>(null);
  const attributeValueSourceRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const attributeValueTargetRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [attributeValueConnectionLines, setAttributeValueConnectionLines] = useState<MergeConnectionLine[]>([]);
  const attributeValueSelectionStartRef = useRef<{ x: number; y: number } | null>(null);
  const attributeValueSelectionMovedRef = useRef(false);
  const attributeValueSuppressNextSourceClickRef = useRef(false);
  const [attributeValueSelectionRect, setAttributeValueSelectionRect] = useState<MergeSelectionRect | null>(null);
  const [attributeValueMergeSelectedSources, setAttributeValueMergeSelectedSources] = useState<Set<string>>(new Set());
  const [showAttrDeleteConfirm, setShowAttrDeleteConfirm] = useState(false);
  const [showAttributeValueManager, setShowAttributeValueManager] = useState(false);
  const attributeValueSettingsDirty = Boolean(activeAttribute && attrDraft && (
    String(attrDraft.defaultValue || '') !== String(activeAttribute.defaultValue || '')
    || attrDraft.options.length !== (Array.isArray(activeAttribute.options) ? activeAttribute.options.length : 0)
    || attrDraft.options.some((option, index) => option !== activeAttribute.options?.[index])
  ));
  const closeAttributeValueManager = useCallback(() => {
    setShowAttributeValueManager(false);
    setAttrDraft(null);
    setAttributeValueMerges({});
    setAttributeValueMergeSource(null);
    setAttributeValueConnectionLines([]);
    setAttributeValueMergeSelectedSources(new Set());
    setAttributeValueSelectionRect(null);
    attributeValueSelectionStartRef.current = null;
    attributeValueSelectionMovedRef.current = false;
    attributeValueSuppressNextSourceClickRef.current = false;
    setShowAttrDeleteConfirm(false);
  }, []);
  const [newClassName, setNewClassName] = useState('');
  const [isAddingClass, setIsAddingClass] = useState(false);
  const [newAttributeName, setNewAttributeName] = useState('');
  const [isAddingAttribute, setIsAddingAttribute] = useState(false);

  const [showMergeWithAttr, setShowMergeWithAttr] = useState(false);
  const [mergeTargetDrafts, setMergeTargetDrafts] = useState<MergeTargetDraft[]>([]);
  const [mergeSourceTargetMap, setMergeSourceTargetMap] = useState<Record<string, string>>({});
  const [mergeAttributeMode, setMergeAttributeMode] = useState<MergeAttributeMode>('single');
  const [mergeAttrName, setMergeAttrName] = useState('source_class');
  const [mergeTargetAttributeNames, setMergeTargetAttributeNames] = useState<Record<string, string>>({});
  const [mergeAttributeValueOverrides, setMergeAttributeValueOverrides] = useState<Record<string, string>>({});
  const [mergeTargetNoneValueOverrides, setMergeTargetNoneValueOverrides] = useState<Record<string, string>>({});
  const [mergeDeletedTargetAttributeIds, setMergeDeletedTargetAttributeIds] = useState<Set<string>>(new Set());
  const mergeMappingGridRef = useRef<HTMLDivElement>(null);
  const mergeSourceRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const mergeTargetRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [mergeConnectionLines, setMergeConnectionLines] = useState<MergeConnectionLine[]>([]);
  const mergeSourceListRef = useRef<HTMLDivElement>(null);
  const mergeSourceSelectionStartRef = useRef<{ x: number; y: number } | null>(null);
  const mergeSourceSelectionMovedRef = useRef(false);
  const mergeSuppressNextSourceClickRef = useRef(false);
  const [mergeSourceSelectionRect, setMergeSourceSelectionRect] = useState<MergeSelectionRect | null>(null);
  const [mergeSelectedSourceIds, setMergeSelectedSourceIds] = useState<Set<string>>(new Set());

  const [classSortDir, setClassSortDir] = useState<'asc' | 'desc' | 'manual'>('manual');
  const [attrSortDir, setAttrSortDir] = useState<'asc' | 'desc' | 'manual'>('manual');

  const [newTargetClassName, setNewTargetClassName] = useState('');
  const resetMergeWithAttributeDraft = useCallback(() => {
    setMergeTargetDrafts([]);
    setMergeSourceTargetMap({});
    setMergeAttributeMode('single');
    setMergeAttrName('source_class');
    setMergeTargetAttributeNames({});
    setMergeAttributeValueOverrides({});
    setMergeTargetNoneValueOverrides({});
    setMergeDeletedTargetAttributeIds(new Set());
    setMergeSelectedSourceIds(new Set());
    setMergeSourceSelectionRect(null);
    mergeSourceSelectionStartRef.current = null;
    mergeSourceSelectionMovedRef.current = false;
    mergeSuppressNextSourceClickRef.current = false;
    setNewTargetClassName('');
  }, []);

  useEffect(() => {
    if (showMergeWithAttr) resetMergeWithAttributeDraft();
  }, [resetMergeWithAttributeDraft, showMergeWithAttr]);

  const addMergeTargetDraft = () => {
    const name = newTargetClassName.trim();
    if (!name || mergeTargetDrafts.some((target) => target.name.toLowerCase() === name.toLowerCase())) return;

    const targetId = `merge-target-${Date.now()}-${mergeTargetDrafts.length}`;
    const color = TAXONOMY_COLORS[mergeTargetDrafts.length % TAXONOMY_COLORS.length];
    setMergeTargetDrafts((previous) => [...previous, { id: targetId, name, color }]);
    setMergeTargetAttributeNames((previous) => ({
      ...previous,
      [targetId]: `${name}_origin`,
    }));
    setNewTargetClassName('');
  };

  const recalculateMergeConnectionLines = useCallback(() => {
    const container = mergeMappingGridRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const lines = Object.entries(mergeSourceTargetMap).flatMap(([sourceId, targetId]) => {
      const sourceElement = mergeSourceRefs.current[sourceId];
      const targetElement = mergeTargetRefs.current[targetId];
      const target = mergeTargetDrafts.find((candidate) => candidate.id === targetId);
      if (!sourceElement || !targetElement || !target) return [];

      const sourceRect = sourceElement.getBoundingClientRect();
      const targetRect = targetElement.getBoundingClientRect();
      return [{
        sourceId,
        targetId,
        x1: sourceRect.right - containerRect.left,
        y1: sourceRect.top + sourceRect.height / 2 - containerRect.top,
        x2: targetRect.left - containerRect.left,
        y2: targetRect.top + targetRect.height / 2 - containerRect.top,
        color: target.color,
      }];
    });

    setMergeConnectionLines(lines);
  }, [mergeSourceTargetMap, mergeTargetDrafts]);

  useLayoutEffect(() => {
    if (!showMergeWithAttr) {
      setMergeConnectionLines([]);
      return;
    }

    const frame = window.requestAnimationFrame(recalculateMergeConnectionLines);
    const handleResize = () => recalculateMergeConnectionLines();
    window.addEventListener('resize', handleResize);
    const container = mergeMappingGridRef.current;
    const resizeObserver = typeof ResizeObserver !== 'undefined' && container
      ? new ResizeObserver(handleResize)
      : null;
    if (resizeObserver && container) resizeObserver.observe(container);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
    };
  }, [recalculateMergeConnectionLines, showMergeWithAttr]);

  const recalculateAttributeValueConnectionLines = useCallback(() => {
    const container = attributeValueMappingGridRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const savedOptions = Array.isArray(activeAttribute?.options) ? activeAttribute.options : [];
    const currentOptions = attrDraft?.options ?? savedOptions;
    const lines = Object.entries(attributeValueMerges).flatMap(([sourceValue, targetValue]) => {
      const sourceId = String(sourceValue).trim();
      const targetId = String(targetValue).trim();
      if (!sourceId || sourceId === targetId) return [];
      const sourceElement = attributeValueSourceRefs.current[sourceId];
      const targetElement = attributeValueTargetRefs.current[targetId];
      const targetIndex = currentOptions.findIndex((option) => String(option).trim() === targetId);
      if (!sourceElement || !targetElement || targetIndex < 0) return [];

      const sourceRect = sourceElement.getBoundingClientRect();
      const targetRect = targetElement.getBoundingClientRect();
      return [{
        sourceId,
        targetId,
        x1: sourceRect.right - containerRect.left,
        y1: sourceRect.top + sourceRect.height / 2 - containerRect.top,
        x2: targetRect.left - containerRect.left,
        y2: targetRect.top + targetRect.height / 2 - containerRect.top,
        color: TAXONOMY_COLORS[targetIndex % TAXONOMY_COLORS.length],
      }];
    });

    setAttributeValueConnectionLines(lines);
  }, [activeAttribute?.options, attrDraft?.options, attributeValueMerges]);

  useLayoutEffect(() => {
    if (!showAttributeValueManager) {
      setAttributeValueConnectionLines([]);
      return;
    }

    const frame = window.requestAnimationFrame(recalculateAttributeValueConnectionLines);
    const handleResize = () => recalculateAttributeValueConnectionLines();
    window.addEventListener('resize', handleResize);
    const container = attributeValueMappingGridRef.current;
    const resizeObserver = typeof ResizeObserver !== 'undefined' && container
      ? new ResizeObserver(handleResize)
      : null;
    if (resizeObserver && container) resizeObserver.observe(container);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
    };
  }, [recalculateAttributeValueConnectionLines, showAttributeValueManager]);

  const updateAttributeValueSourceSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    const container = attributeValueSourceListRef.current;
    const start = attributeValueSelectionStartRef.current;
    if (!container || !start) return;

    const containerRect = container.getBoundingClientRect();
    const current = {
      x: event.clientX - containerRect.left + container.scrollLeft,
      y: event.clientY - containerRect.top + container.scrollTop,
    };
    const selection = {
      left: Math.min(start.x, current.x),
      top: Math.min(start.y, current.y),
      right: Math.max(start.x, current.x),
      bottom: Math.max(start.y, current.y),
    };
    if (selection.right - selection.left > 4 || selection.bottom - selection.top > 4) {
      attributeValueSelectionMovedRef.current = true;
    }
    setAttributeValueSelectionRect({
      left: selection.left,
      top: selection.top,
      width: selection.right - selection.left,
      height: selection.bottom - selection.top,
    });

    const selectionViewport = {
      left: containerRect.left + selection.left - container.scrollLeft,
      right: containerRect.left + selection.right - container.scrollLeft,
      top: containerRect.top + selection.top - container.scrollTop,
      bottom: containerRect.top + selection.bottom - container.scrollTop,
    };
    const selectedSources = (Object.entries(attributeValueSourceRefs.current) as Array<[string, HTMLDivElement | null]>)
      .filter(([, element]) => {
        if (!element) return false;
        const cardRect = element.getBoundingClientRect();
        return cardRect.right >= selectionViewport.left
          && cardRect.left <= selectionViewport.right
          && cardRect.bottom >= selectionViewport.top
          && cardRect.top <= selectionViewport.bottom;
      })
      .map(([source]) => source);
    setAttributeValueMergeSelectedSources(new Set(selectedSources));
    setAttributeValueMergeSource(selectedSources[0] || null);
  };

  const startAttributeValueSourceSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('[data-attribute-value-drag-handle]')) return;
    const container = attributeValueSourceListRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    attributeValueSelectionStartRef.current = {
      x: event.clientX - containerRect.left + container.scrollLeft,
      y: event.clientY - containerRect.top + container.scrollTop,
    };
    attributeValueSelectionMovedRef.current = false;
    attributeValueSuppressNextSourceClickRef.current = false;
    setAttributeValueSelectionRect({
      left: attributeValueSelectionStartRef.current.x,
      top: attributeValueSelectionStartRef.current.y,
      width: 0,
      height: 0,
    });
    setAttributeValueMergeSelectedSources(new Set());
    container.setPointerCapture(event.pointerId);
  };

  const finishAttributeValueSourceSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!attributeValueSelectionStartRef.current) return;
    updateAttributeValueSourceSelection(event);
    attributeValueSuppressNextSourceClickRef.current = attributeValueSelectionMovedRef.current;
    attributeValueSelectionStartRef.current = null;
    attributeValueSelectionMovedRef.current = false;
    setAttributeValueSelectionRect(null);
    if (attributeValueSourceListRef.current?.hasPointerCapture(event.pointerId)) {
      attributeValueSourceListRef.current.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    if (!showAttributeValueManager) return;
    const clearAttributeValueSelectionOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      attributeValueSelectionStartRef.current = null;
      attributeValueSelectionMovedRef.current = false;
      attributeValueSuppressNextSourceClickRef.current = false;
      setAttributeValueSelectionRect(null);
      setAttributeValueMergeSelectedSources(new Set());
      setAttributeValueMergeSource(null);
    };
    window.addEventListener('keydown', clearAttributeValueSelectionOnEscape);
    return () => window.removeEventListener('keydown', clearAttributeValueSelectionOnEscape);
  }, [showAttributeValueManager]);

  const [previewStem, setPreviewStem] = useState<string | null>(null);
  const [previewViewId, setPreviewViewId] = useState<string>('');
  const [previewObjects, setPreviewObjects] = useState<PreviewObject[]>([]);
  const [previewObjectIndex, setPreviewObjectIndex] = useState<number | null>(null);
  const [previewCounts, setPreviewCounts] = useState<Record<string, number>>({});
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [previewAnnotationDimensions, setPreviewAnnotationDimensions] = useState<PreviewDimensions | null>(null);
  const [previewImageDimensions, setPreviewImageDimensions] = useState<PreviewDimensions | null>(null);

  useEffect(() => {
    onCacheTimestampChange?.(
      typeof statsData?.last_updated === 'string' ? statsData.last_updated : null,
    );
  }, [onCacheTimestampChange, statsData?.last_updated]);

  // Keep a render-time snapshot so a dialog unmount can persist the latest
  // browsing position even when React effects have not run yet.
  latestViewStateRef.current = {
    activeTab,
    annotationTableOverlap,
    selectedClassId,
    selectedAttributeId,
    selectedAttributeValue: selectedAttributeValue ?? restoredAttributeValueRef.current,
    previewStem: previewStem ?? restoredPreviewStemRef.current,
    previousPreviewStem: previousPreviewStemRef.current,
    previewViewId,
    expanded: {
      taxonomy: expanded.taxonomy,
      classes: expanded.classes,
      attributes: expanded.attributes,
    },
  };

  // Taxonomy Manager is opened as a dialog, so keep its browsing position
  // separately from the project data and restore it when the dialog reopens.
  useEffect(() => {
    const saved = readTaxonomyViewState(taxonomyViewStateKey);

    setActiveTab(isTaxonomyDashboardTab(saved?.activeTab) ? saved.activeTab : 'overview');
    const savedOverlap = saved?.annotationTableOverlap;
    setAnnotationTableOverlap({
      active: savedOverlap?.active === true,
      mode: savedOverlap?.mode === 'iou' ? 'iou' : 'ios',
      threshold: typeof savedOverlap?.threshold === 'number'
        ? Math.max(10, Math.min(100, savedOverlap.threshold))
        : 80,
    });
    setSelectedClassId(typeof saved?.selectedClassId === 'string' ? saved.selectedClassId : null);
    const selectedAttributeId = typeof saved?.selectedAttributeId === 'string' ? saved.selectedAttributeId : null;
    const selectedAttributeValue = normalizeAttributeValue(saved?.selectedAttributeValue);
    setSelectedAttributeId(selectedAttributeId);
    setSelectedAttributeValue(selectedAttributeValue);
    restoredAttributeIdRef.current = selectedAttributeId;
    restoredAttributeValueRef.current = selectedAttributeValue;
    setPreviewViewId(typeof saved?.previewViewId === 'string' ? saved.previewViewId : '');
    const savedPreviewStem = typeof saved?.previewStem === 'string' ? saved.previewStem : null;
    const savedPreviousPreviewStem = typeof saved?.previousPreviewStem === 'string'
      ? saved.previousPreviewStem
      : null;
    restoredPreviewStemRef.current = savedPreviewStem;
    previousPreviewStemRef.current = savedPreviousPreviewStem;
    setPreviewStem(restoredPreviewStemRef.current);
    setExpanded({
      taxonomy: saved?.expanded?.taxonomy ?? true,
      classes: saved?.expanded?.classes ?? true,
      attributes: saved?.expanded?.attributes ?? true,
    });
    setRestoredViewStateKey(taxonomyViewStateKey);
  }, [taxonomyViewStateKey]);

  const persistTaxonomyViewState = useCallback((overrides: Partial<TaxonomyDashboardViewState> = {}) => {
    if (typeof window === 'undefined') return;
    // Explicit navigation actions (scene/value/object clicks) must be saved
    // even if the restore effect has not finished during this render.
    if (restoredViewStateKey !== taxonomyViewStateKey && Object.keys(overrides).length === 0) return;

    const viewState: TaxonomyDashboardViewState = {
      activeTab,
      annotationTableOverlap,
      selectedClassId,
      selectedAttributeId,
      selectedAttributeValue: selectedAttributeValue ?? restoredAttributeValueRef.current,
      previewStem: previewStem ?? restoredPreviewStemRef.current,
      previousPreviewStem: previousPreviewStemRef.current,
      previewViewId,
      expanded: {
        taxonomy: expanded.taxonomy,
        classes: expanded.classes,
        attributes: expanded.attributes,
      },
      ...overrides,
    };

    // Keep the in-memory copy in sync as well. Reopening the dialog prefers
    // this cache over localStorage, so updating localStorage alone could bring
    // back an older scene/value after a fast close-and-reopen.
    latestViewStateRef.current = viewState;
    taxonomyViewStateMemory.set(taxonomyViewStateKey, viewState);
    try {
      window.localStorage.setItem(taxonomyViewStateKey, JSON.stringify(viewState));
    } catch (error) {
      console.warn('Failed to save Taxonomy Manager view state:', error);
    }
  }, [
    activeTab,
    annotationTableOverlap,
    expanded.attributes,
    expanded.classes,
    expanded.taxonomy,
    previewStem,
    previewViewId,
    restoredViewStateKey,
    selectedAttributeId,
    selectedAttributeValue,
    selectedClassId,
    taxonomyViewStateKey,
  ]);

  useEffect(() => {
    persistTaxonomyViewState();
  }, [persistTaxonomyViewState]);

  useEffect(() => () => {
    if (
      restoredViewStateKey !== taxonomyViewStateKey
      || typeof window === 'undefined'
      || !latestViewStateRef.current
    ) return;

    const viewState = latestViewStateRef.current;
    taxonomyViewStateMemory.set(taxonomyViewStateKey, viewState);
    try {
      window.localStorage.setItem(taxonomyViewStateKey, JSON.stringify(viewState));
    } catch (error) {
      console.warn('Failed to save Taxonomy Manager view state on close:', error);
    }
  }, [restoredViewStateKey, taxonomyViewStateKey]);

  const resolveStoreStem = useCallback((stem: string) => {
    return stems.find((s: string) => s === stem || s.startsWith(stem)) || stem;
  }, [stems]);

  const previewView = useMemo(
    () => views?.find((view: any) => view.id === previewViewId)
      || views?.find((view: any) => view.isMain)
      || views?.[0],
    [previewViewId, views],
  );
  const previewLabelSource = previewView?.labelSource || 'workspace';

  const getWorkspaceJsonPath = useCallback((stem: string) => {
    const resolved = resolveStoreStem(stem);
    const annotationDirectory = previewLabelSource === 'none'
      ? ''
      : previewLabelSource !== 'workspace'
        ? previewLabelSource
        : workspacePath;
    const base = String(annotationDirectory || '').replace(/[\\/]+$/, '');
    return base ? `${base}/${resolved}.json` : '';
  }, [previewLabelSource, resolveStoreStem, workspacePath]);

  const classSceneStems = useMemo(
    () => activeClass ? (statsData?.classes?.[activeClass.name]?.stems || []) : [],
    [activeClass, statsData]
  );

  const attributeValueStems = useMemo(
    () => activeAttribute
      ? (statsData?.global?.attribute_value_stems?.[activeAttribute.name] || {})
      : {},
    [activeAttribute?.name, statsData]
  );

  const attributeValueOptions = useMemo<PreviewValueOption[]>(() => {
    if (!activeAttribute) return [];

    const attributeDetails = statsData?.global?.attribute_details?.[activeAttribute.name] || {};
    const configuredValues = Array.isArray(activeAttribute.options)
      ? activeAttribute.options.map((value: any) => String(value).trim()).filter(Boolean)
      : [];
    const defaultValue = normalizeAttributeValue(activeAttribute.defaultValue);
    const values = Array.from(new Set([
      ...configuredValues,
      ...(defaultValue ? [defaultValue] : []),
      ...Object.keys(attributeDetails),
      ...Object.keys(attributeValueStems),
    ]));

    return values.map((value) => ({
      value,
      objectCount: Number(attributeDetails[value] || 0),
      sceneCount: Array.isArray(attributeValueStems[value]) ? attributeValueStems[value].length : 0,
    }));
  }, [activeAttribute?.defaultValue, activeAttribute?.name, activeAttribute?.options, attributeValueStems, statsData]);

  const attributeValueDistributionRows = useMemo<DistributionRow[]>(() => {
    const total = attributeValueOptions.reduce((sum, option) => sum + option.objectCount, 0);
    return attributeValueOptions.map((option) => ({
      label: option.value,
      secondary: String(option.sceneCount),
      count: option.objectCount,
      share: total > 0 ? option.objectCount / total : 0,
    }));
  }, [attributeValueOptions]);

  const attributeValueDistributionSeries = useMemo<DistributionSeries[]>(() => (
    attributeValueDistributionRows.map((row, index) => ({
      label: row.label,
      count: row.count,
      color: DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
    }))
  ), [attributeValueDistributionRows]);

  const attributeDefaultValue = normalizeAttributeValue(activeAttribute?.defaultValue);
  const rawSelectedAttributeValue = normalizeAttributeValue(selectedAttributeValue);
  const attributeValueExists = rawSelectedAttributeValue
    ? attributeValueStems[rawSelectedAttributeValue] !== undefined
      || attributeValueOptions.some((option) => option.value === rawSelectedAttributeValue)
    : false;
  const attributeFallbackValue = attributeDefaultValue && attributeValueOptions.some((option) => option.value === attributeDefaultValue)
    ? attributeDefaultValue
    : attributeValueOptions[0]?.value ?? null;
  // One canonical value drives the value selector, the scene filter and the
  // preview. When the persisted state is empty (or stale), fall back to the
  // value the selector displays instead of filtering by null.
  const selectedAttributeValueKey = attributeValueExists ? rawSelectedAttributeValue : attributeFallbackValue;
  const attributeSelectValue = selectedAttributeValueKey || undefined;

  const attributeSceneStems = useMemo(
    () => {
      if (!selectedAttributeValueKey) return [];
      return attributeValueStems[selectedAttributeValueKey] || [];
    },
    [attributeValueStems, selectedAttributeValueKey]
  );

  useEffect(() => {
    if (!activeAttribute) return;

    const values = attributeValueOptions.map((option) => option.value);
    // Applying a value edit invalidates the statistics for a short period.
    // Keep the explicitly selected value during that period; otherwise the
    // transient empty/partial option list can select its first item again.
    const editValue = attributeEditRestoreRef.current?.value;
    if (values.length === 0) {
      if (editValue !== undefined) {
        restoredAttributeValueRef.current = editValue;
        setSelectedAttributeValue(editValue);
        return;
      }
      if (statsStatus === 'done') {
        restoredAttributeValueRef.current = null;
        setSelectedAttributeValue(null);
      }
      return;
    }

    setSelectedAttributeValue((current) => {
      const preferredValue = editValue ?? current ?? restoredAttributeValueRef.current;
      if (preferredValue && (
        values.includes(preferredValue)
        || statsStatus !== 'done'
        || editValue !== undefined
      )) {
        restoredAttributeValueRef.current = preferredValue;
        return preferredValue;
      }

      const defaultValue = normalizeAttributeValue(activeAttribute.defaultValue);
      const nextValue = (defaultValue && values.includes(defaultValue)
        ? defaultValue
        : values[0]) || null;
      restoredAttributeValueRef.current = nextValue;
      return nextValue;
    });
  }, [activeAttribute, attributeValueOptions, statsStatus]);


  const isClassPreview = activeTab === 'classes' && !!activeClass;
  const isAttributePreview = activeTab === 'attributes' && !!activeAttribute;
  const previewSceneStems = isClassPreview
    ? classSceneStems
    : isAttributePreview
      ? attributeSceneStems
      : [];
  const previewSceneStemsKey = previewSceneStems.join('|');
  const previewFilterKey = isClassPreview
    ? `class:${activeClass?.name || ''}`
    : isAttributePreview
      ? `attribute:${activeAttribute?.name || ''}:${selectedAttributeValueKey || '__none__'}`
      : '';
  const previewColor = isClassPreview ? (activeClass?.color || '#3b82f6') : '#8b5cf6';

  const loadPreviewDataForStem = useCallback(async (stem: string): Promise<PreviewLoadResult> => {
    const jsonPath = getWorkspaceJsonPath(stem);
    if (!jsonPath) return { objects: [], dimensions: null };
    const rawData = await getFileContent(jsonPath);
    const data = typeof rawData.content === 'string' ? JSON.parse(rawData.content) : rawData;
    const shapes = Array.isArray(data?.shapes) ? data.shapes : [];
    const dimensions = getPreviewDimensionsFromAnnotation(data);
    let objects = shapes.map((shape: any, index: number) => shapeToPreviewObject(shape, index));

    if (isClassPreview && activeClass) {
      objects = objects.filter((obj: PreviewObject) => obj.label === activeClass.name);
    } else if (isAttributePreview && activeAttribute) {
      const expectedValue = selectedAttributeValueKey === null || selectedAttributeValueKey === undefined
        ? null
        : String(selectedAttributeValueKey).trim();

      objects = shapes
        .map((shape: any, index: number) => ({ shape, index }))
        .filter(({ shape }: { shape: any }) => {
          const value = shape.attributes?.[activeAttribute.name];
          if (expectedValue === null) {
            return value !== undefined;
          }
          if (expectedValue === '(empty)') {
            return value !== undefined && String(value).trim() === '';
          }
          return value !== undefined && String(value).trim() === expectedValue;
        })
        .map(({ shape, index }: { shape: any; index: number }) => shapeToPreviewObject(shape, index));
    }

    return { objects, dimensions };
  }, [
    activeAttribute?.name,
    activeClass?.name,
    getWorkspaceJsonPath,
    isAttributePreview,
    isClassPreview,
    selectedAttributeValueKey,
  ]);

  const handlePreviewStemChange = useCallback((stem: string) => {
    const currentStem = previewStem ?? restoredPreviewStemRef.current;
    if (currentStem && currentStem !== stem) {
      previousPreviewStemRef.current = currentStem;
    }
    restoredPreviewStemRef.current = stem;
    setPreviewStem(stem);
    persistTaxonomyViewState({
      previewStem: stem,
      previousPreviewStem: previousPreviewStemRef.current,
    });
  }, [persistTaxonomyViewState, previewStem]);

  const handleAttributeValueChange = useCallback((value: string) => {
    const currentStem = previewStem ?? restoredPreviewStemRef.current;
    const previousStem = previousPreviewStemRef.current;
    const selectedValue = normalizeAttributeValue(value);
    if (!selectedValue) return;
    const nextSceneStems = Array.isArray(attributeValueStems[selectedValue])
      ? attributeValueStems[selectedValue]
      : [];
    const sceneListIsReady = statsStatus === 'done' && !attributeEditRestoreRef.current;
    const nextStem = nextSceneStems.length === 0
      ? sceneListIsReady
        ? null
        : currentStem || previousStem || null
      : findMatchingSceneStem(nextSceneStems, currentStem)
        || findMatchingSceneStem(nextSceneStems, previousStem)
        || nextSceneStems[0]
        || null;

    if (nextStem && nextStem !== currentStem) {
      previousPreviewStemRef.current = currentStem || previousStem || null;
    }
    restoredAttributeValueRef.current = selectedValue;
    restoredPreviewStemRef.current = nextStem;
    setSelectedAttributeValue(selectedValue);
    setPreviewStem(nextStem);
    persistTaxonomyViewState({
      selectedAttributeValue: selectedValue,
      previewStem: nextStem,
      previousPreviewStem: previousPreviewStemRef.current,
    });
  }, [attributeValueStems, persistTaxonomyViewState, previewStem, statsStatus]);

  const handleAttributeSelection = useCallback((attributeId: string) => {
    const nextAttribute = taxonomyAttributes.find((attribute: any) => attribute.id === attributeId);
    if (!nextAttribute) return;
    if (activeTab === 'attributes' && selectedAttributeId === attributeId) return;

    const defaultValue = normalizeAttributeValue(nextAttribute.defaultValue);
    const firstConfiguredValue = Array.isArray(nextAttribute.options)
      ? nextAttribute.options
        .map((value: any) => normalizeAttributeValue(value))
        .find((value: string | null): value is string => Boolean(value)) || null
      : null;

    // Set the new attribute's value in the same interaction as the attribute
    // switch. The effect below still validates it against statistics, but the
    // first render already has a matching highlighted value-list item.
    const nextValue = defaultValue || firstConfiguredValue;
    restoredAttributeIdRef.current = null;
    restoredAttributeValueRef.current = nextValue;
    setActiveTab('attributes');
    setSelectedAttributeId(attributeId);
    setSelectedAttributeValue(nextValue);
  }, [activeTab, selectedAttributeId, taxonomyAttributes]);

  useEffect(() => {
    if ((!isClassPreview && !isAttributePreview) || previewSceneStems.length === 0) return;

    const handleSceneKeyboardNavigation = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;

      const target = event.target as HTMLElement | null;
      const tagName = target?.tagName.toLowerCase();
      if (
        tagName === 'input'
        || tagName === 'textarea'
        || tagName === 'select'
        || target?.isContentEditable
        || target?.closest('[role="combobox"]')
      ) return;

      const key = event.key.toLowerCase();
      if (key !== 'a' && key !== 'd') return;

      const currentIndex = previewStem
        ? previewSceneStems.findIndex((stem) => (
          stem === previewStem
          || stem.startsWith(previewStem)
          || previewStem.startsWith(stem)
        ))
        : -1;
      const baseIndex = currentIndex >= 0 ? currentIndex : 0;
      const nextIndex = key === 'a' ? baseIndex - 1 : baseIndex + 1;

      // Stop at the ends instead of wrapping to the opposite side of the list.
      if (nextIndex < 0 || nextIndex >= previewSceneStems.length) return;

      event.preventDefault();
      handlePreviewStemChange(previewSceneStems[nextIndex]);
    };

    window.addEventListener('keydown', handleSceneKeyboardNavigation);
    return () => window.removeEventListener('keydown', handleSceneKeyboardNavigation);
  }, [handlePreviewStemChange, isAttributePreview, isClassPreview, previewSceneStems, previewStem]);

  useEffect(() => {
    const rememberedCurrentStem = previewStem ?? restoredPreviewStemRef.current;
    const rememberedPreviousStem = previousPreviewStemRef.current;

    if (!previewFilterKey) {
      setPreviewStem(null);
      setPreviewObjectIndex(null);
      setPreviewObjects([]);
      setPreviewError('');
      return;
    }

    const currentMatch = findMatchingSceneStem(previewSceneStems, rememberedCurrentStem);
    const previousMatch = findMatchingSceneStem(previewSceneStems, rememberedPreviousStem);
    const sceneListIsReady = statsStatus === 'done' && !attributeEditRestoreRef.current;
    const nextStem = previewSceneStems.length === 0
      ? sceneListIsReady
        ? null
        : rememberedCurrentStem || rememberedPreviousStem || null
      : currentMatch || previousMatch || previewSceneStems[0] || null;

    // If the current scene disappeared from the selected value, move to the
    // previously browsed scene when it is still available. Keep the old
    // current scene as history so the next navigation remains predictable.
    if (nextStem && nextStem !== rememberedCurrentStem) {
      previousPreviewStemRef.current = rememberedCurrentStem || rememberedPreviousStem || null;
    }
    restoredPreviewStemRef.current = nextStem;
    setPreviewStem(nextStem);
    setPreviewObjectIndex(null);
    setPreviewObjects([]);
    setPreviewError('');
  }, [previewFilterKey, previewSceneStemsKey, previewStem, statsStatus, stems.join('|')]);

  // 编辑 attribute value 时只恢复 value 选择；scene 是否仍属于该 value
  // 交给上面的 current/previous scene 选择逻辑处理。
  useEffect(() => {
    const editRestore = attributeEditRestoreRef.current;
    if (!editRestore || !isAttributePreview || !activeAttribute) return;
    if (editRestore.value !== selectedAttributeValue) {
      restoredAttributeValueRef.current = editRestore.value;
      setSelectedAttributeValue(editRestore.value);
    }
  }, [
    activeAttribute?.id,
    isAttributePreview,
    selectedAttributeValue,
  ]);

  useEffect(() => {
    if (
      !shouldScrollClassSceneOnMountRef.current
      || activeTab !== 'classes'
      || !previewStem
      || !classSceneListRef.current
    ) return;

    const target = Array.from(
      classSceneListRef.current.querySelectorAll('[data-scene-stem]')
    ).find((element) => (element as HTMLElement).dataset.sceneStem === previewStem) as HTMLElement | undefined;

    if (target) {
      target.scrollIntoView({ behavior: 'auto', block: 'start' });
      shouldScrollClassSceneOnMountRef.current = false;
    }
  }, [activeTab, classSceneStems.join('|'), previewStem]);

  useEffect(() => {
    if (!views?.length) return;
    const mainView = views.find((v: any) => v.isMain) || views[0];
    if (!previewViewId || !views.some((v: any) => v.id === previewViewId)) {
      setPreviewViewId(mainView?.id || '');
    }
  }, [views, previewViewId]);

  useEffect(() => {
    let cancelled = false;
    const loadCounts = async () => {
      if (!previewFilterKey || !previewSceneStems.length) {
        setPreviewCounts({});
        return;
      }
      const entries = await Promise.all(
        previewSceneStems.map(async (stem: string) => {
          try {
            const result = await loadPreviewDataForStem(stem);
            return [stem, result.objects.length] as const;
          } catch {
            return [stem, 0] as const;
          }
        })
      );
      if (!cancelled) setPreviewCounts(Object.fromEntries(entries));
    };
    loadCounts();
    return () => { cancelled = true; };
  }, [loadPreviewDataForStem, previewFilterKey, previewSceneStems.join('|')]);

  useEffect(() => {
    let cancelled = false;
    const loadPreview = async () => {
      if (!previewFilterKey || !previewStem) {
        setPreviewObjects([]);
        setPreviewAnnotationDimensions(null);
        setPreviewLoading(false);
        setPreviewError('');
        return;
      }
      setPreviewObjects([]);
      setPreviewAnnotationDimensions(null);
      setPreviewObjectIndex(null);
      setPreviewLoading(true);
      setPreviewError('');
      try {
        const result = await loadPreviewDataForStem(previewStem);
        if (!cancelled) {
          setPreviewObjects(result.objects);
          setPreviewAnnotationDimensions(result.dimensions);
          setPreviewObjectIndex(null);
          setPreviewCounts(prev => ({ ...prev, [previewStem]: result.objects.length }));
        }
      } catch (err: any) {
        if (!cancelled) {
          setPreviewObjects([]);
          setPreviewAnnotationDimensions(null);
          setPreviewObjectIndex(null);
          setPreviewError(err?.message || t('common.failed'));
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    };
    loadPreview();
    return () => { cancelled = true; };
  }, [loadPreviewDataForStem, previewFilterKey, previewSceneStemsKey, previewStem, statsStatus, t]);

  const previewFolder = useMemo(
    () => folders?.find((f: any) => f.id === previewView?.folderId),
    [folders, previewView]
  );

  const previewImageUrl = useMemo(() => {
    if (!previewStem || !previewView || !previewFolder) return '';
    const resolvedStem = resolveStoreStem(previewStem);
    const exactFileName = sceneGroups?.[resolvedStem]?.[previewFolder.path];
    const ext = previewFolder.extension || '.tif';
    const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
    const fileName = exactFileName || `${resolvedStem}${previewFolder.suffix || ''}${normalizedExt}`;
    return getPreviewImageUrl(
      previewFolder.path,
      fileName,
      previewView.bands || [1, 2, 3],
      previewView.colormap || 'gray',
      undefined,
      previewFolder.rawProfile
    );
  }, [previewStem, previewView, previewFolder, sceneGroups, resolveStoreStem]);

  useEffect(() => {
    if (!previewImageUrl || typeof window === 'undefined') {
      setPreviewImageDimensions(null);
      return;
    }

    let cancelled = false;
    const image = new window.Image();
    image.onload = () => {
      if (cancelled) return;
      const width = Number(image.naturalWidth || image.width);
      const height = Number(image.naturalHeight || image.height);
      setPreviewImageDimensions(
        Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
          ? { width, height }
          : null,
      );
    };
    image.onerror = () => {
      if (!cancelled) setPreviewImageDimensions(null);
    };
    image.src = previewImageUrl;

    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [previewImageUrl]);

  const previewDimensions = useMemo(() => {
    const width = previewImageDimensions?.width
      || previewAnnotationDimensions?.width
      || previewFolder?.metadata?.width
      || 1024;
    const height = previewImageDimensions?.height
      || previewAnnotationDimensions?.height
      || previewFolder?.metadata?.height
      || 1024;
    return { width, height };
  }, [previewAnnotationDimensions, previewFolder, previewImageDimensions]);

  const previewDisplayObjects = useMemo(
    () => previewObjects.map(obj => mapObjectToView(obj, previewView)),
    [previewObjects, previewView]
  );

  const previewViewBox = useMemo(
    () => getPreviewViewBox(
      previewObjectIndex === null ? undefined : previewDisplayObjects[previewObjectIndex],
      previewDimensions
    ),
    [previewDisplayObjects, previewObjectIndex, previewDimensions]
  );

  const selectedSourcePath = useMemo(() => {
    if (!taxonomyLabelSource) return workspacePath || '';
    const isKnown = taxonomyLabelSource === workspacePath
      || labelFolders.some((path) => normalizeLabelFolderPath(path) === normalizeLabelFolderPath(taxonomyLabelSource));
    return isKnown ? taxonomyLabelSource : (workspacePath || '');
  }, [labelFolders, taxonomyLabelSource, workspacePath]);

  const isReadOnlySource = Boolean(
    selectedSourcePath
    && workspacePath
    && normalizeLabelFolderPath(selectedSourcePath) !== normalizeLabelFolderPath(workspacePath),
  );

  // Only the Main Workspace is writable. Other label folders are reference
  // label sources: their annotations and attribute values can be inspected,
  // but taxonomy edits must never rewrite their JSON files.
  const getSaveDirs = (): string[] => {
    if (workspacePath) return [workspacePath];
    const activeLabelDirs = uniqueLabelFolderPaths(labelFolders);
    if (activeLabelDirs.length > 0) return activeLabelDirs;
    return folders.map((f: any) => f.path).filter(Boolean);
  };

  // Statistics follow the selected label source, including read-only ones.
  const getStatisticsSaveDirs = (): string[] => {
    if (selectedSourcePath) return [selectedSourcePath];
    return getSaveDirs();
  };

  const handleOpenPreviewScene = useCallback((stem: string) => {
    const storeStems = useStore.getState().stems;
    const matchedStem = storeStems.find((candidate: string) => candidate.startsWith(stem));

    if (matchedStem) {
      setPendingAnnotationFocus(null);
      // Persist synchronously before unmounting the dialog. The normal state
      // effect may not get a chance to run during the double-click transition.
      restoredPreviewStemRef.current = stem;
      persistTaxonomyViewState({
        previewStem: stem,
        selectedAttributeValue,
      });
      onClose?.();
      setTimeout(() => {
        setCurrentStem(matchedStem);
        setActiveModule('workspace');
      }, 150);
      return;
    }

    openDialog({
      type: 'warning',
      title: t('taxonomyDashboard.sceneNotFound'),
      description: t('taxonomyDashboard.sceneNotFoundDesc', { stem }),
      confirmText: t('taxonomyDashboard.gotIt'),
      hideCancel: true,
    });
  }, [
    onClose,
    openDialog,
    persistTaxonomyViewState,
    selectedAttributeValue,
    setActiveModule,
    setCurrentStem,
    setPendingAnnotationFocus,
    t,
  ]);

  const handleOpenPreviewObject = useCallback((index: number) => {
    if (!previewStem) return;

    const targetObject = previewObjects[index];
    if (!targetObject) return;

    const storeStems = useStore.getState().stems;
    const matchedStem = storeStems.find((candidate: string) => candidate === previewStem)
      || storeStems.find((candidate: string) => candidate.startsWith(previewStem));

    if (!matchedStem) {
      openDialog({
        type: 'warning',
        title: t('taxonomyDashboard.sceneNotFound'),
        description: t('taxonomyDashboard.sceneNotFoundDesc', { stem: previewStem }),
        confirmText: t('taxonomyDashboard.gotIt'),
        hideCancel: true,
      });
      return;
    }

    setPendingAnnotationFocus({
      stem: matchedStem,
      index: targetObject.sourceIndex ?? index,
    });
    restoredPreviewStemRef.current = previewStem;
    persistTaxonomyViewState({
      previewStem,
      selectedAttributeValue,
    });
    onClose?.();
    setTimeout(() => {
      setCurrentStem(matchedStem);
      setActiveModule('workspace');
    }, 150);
  }, [
    onClose,
    openDialog,
    persistTaxonomyViewState,
    previewObjects,
    previewStem,
    selectedAttributeValue,
    setActiveModule,
    setCurrentStem,
    setPendingAnnotationFocus,
    t,
  ]);

  const handleOpenAnnotationFromTable = useCallback((annotation: Annotation, sceneObjectIndex: number) => {
    const storeStems = useStore.getState().stems;
    const matchedStem = storeStems.find((candidate: string) => candidate === annotation.stem)
      || storeStems.find((candidate: string) => candidate.startsWith(annotation.stem));

    if (!matchedStem) {
      openDialog({
        type: 'warning',
        title: t('taxonomyDashboard.sceneNotFound'),
        description: t('taxonomyDashboard.sceneNotFoundDesc', { stem: annotation.stem }),
        confirmText: t('taxonomyDashboard.gotIt'),
        hideCancel: true,
      });
      return;
    }

    if (annotation.sourcePath) {
      // The main canvas edits the Main Workspace. A secondary-folder row can
      // still navigate to its scene, but must not use that folder's shape
      // index to focus a potentially different main-workspace object.
      setPendingAnnotationFocus(null);
    } else {
      setPendingAnnotationFocus({
        stem: matchedStem,
        index: annotation.sourceIndex ?? sceneObjectIndex,
      });
    }
    onClose?.();
    setTimeout(() => {
      setCurrentStem(matchedStem);
      setActiveModule('workspace');
    }, 150);
  }, [
    onClose,
    openDialog,
    setActiveModule,
    setCurrentStem,
    setPendingAnnotationFocus,
    t,
  ]);

  const beginTaxonomyWrite = (stageName: string, includesStatisticsStage = false) => {
    const operationKey = processingOperationKeyRef.current + 1;
    processingOperationKeyRef.current = operationKey;
    taxonomyOperationStartTimeRef.current = new Date().toISOString();
    taxonomyOperationNameRef.current = stageName;
    setProcessingProgress({
      operationKey,
      stageIndex: 1,
      stageCount: includesStatisticsStage ? 2 : 1,
      stageName,
      current: 0,
      total: 0,
    });
    setIsProcessing(true);
    return operationKey;
  };

  const moveTaxonomyProgressToStatistics = () => {
    setProcessingProgress((current) => current ? {
      ...current,
      stageIndex: 2,
      stageCount: 2,
      stageName: t('taxonomyDashboard.refreshingStatistics', 'Refreshing statistics'),
      current: 0,
      total: 0,
    } : current);
  };

  const finishTaxonomyWrite = () => {
    setProcessingProgress(null);
    setIsProcessing(false);
    taxonomyOperationStartTimeRef.current = null;
    taxonomyOperationNameRef.current = null;
  };

  // Wait for the bottom progress row to be removed before opening the result
  // dialog. Otherwise the dialog can briefly appear over a stale progress
  // layout while React is committing the final operation state.
  const queueTaxonomyDialog = (options: DialogOptions) => {
    const isOperationResult = (options.type === 'success' || options.type === 'danger')
      && !options.result
      && taxonomyOperationStartTimeRef.current;
    const resultOptions: DialogOptions = isOperationResult
      ? {
          ...options,
          result: {
            operation: taxonomyOperationNameRef.current || options.title,
            startTime: taxonomyOperationStartTimeRef.current || undefined,
            endTime: new Date().toISOString(),
            details: options.type === 'danger'
              ? []
              : (options.description || '').split(/\r?\n/).filter(Boolean).map((line) => {
                  const separatorIndex = line.indexOf(':');
                  if (separatorIndex > 0 && separatorIndex < 40) {
                    return {
                      label: line.slice(0, separatorIndex).trim(),
                      value: line.slice(separatorIndex + 1).trim(),
                    };
                  }
                  return { label: t('common.result'), value: line };
                }),
            note: options.type === 'danger' ? options.description : undefined,
          },
        }
      : options;
    window.setTimeout(() => openDialog(resultOptions), 0);
  };

  const createTaxonomyResult = (
    details: DialogResultDetail[],
    operation?: string,
    note?: string,
  ) => ({
    operation: operation || taxonomyOperationNameRef.current || '',
    startTime: taxonomyOperationStartTimeRef.current || undefined,
    endTime: new Date().toISOString(),
    details,
    ...(note ? { note } : {}),
  });

  const runTaxonomyWrite = async (
    operation: TaxonomyJobOperation,
    payload: Record<string, any>,
    stageName: string,
    includesStatisticsStage = false,
  ) => {
    // Defense in depth: the editing panes are disabled for reference sources,
    // but an editor opened before switching sources must not write either.
    if (isReadOnlySource) {
      throw new Error(t(
        'taxonomyDashboard.readOnlySourceDesc',
        'Switch to the main workspace to edit labels. Reference label sources are read-only.',
      ));
    }
    const operationKey = beginTaxonomyWrite(stageName, includesStatisticsStage);
    return runTaxonomyJob(operation, payload, (job: TaxonomyJobState) => {
      setProcessingProgress((current) => {
        if (!current || current.operationKey !== operationKey) return current;
        return {
          ...current,
          current: job.current,
          total: job.total,
        };
      });
    });
  };

  const refreshStats = async () => {
    moveTaxonomyProgressToStatistics();
    await loadStatistics(true);
  };

  // The advanced workflow starts with every current taxonomy class as a source.
  // Target classes are temporary drafts and only enter the taxonomy after confirmation.
  const allSourceClasses = useMemo(() => {
    if (!showMergeWithAttr) return [];
    return [...taxonomyClasses].sort((a: any, b: any) => a.name.localeCompare(b.name));
  }, [showMergeWithAttr, taxonomyClasses]);

  const getMergeSourceIdsFromDrop = (event: React.DragEvent<HTMLElement>) => {
    const raw = event.dataTransfer.getData('application/x-multianno-source-ids')
      || event.dataTransfer.getData('text/plain');
    if (!raw) return [];

    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.filter((id): id is string => typeof id === 'string')))
          .filter((id) => allSourceClasses.some((sourceClass: any) => sourceClass.id === id));
      }
    } catch {
      // A single source id is stored as plain text for backward compatibility.
    }

    return allSourceClasses.some((sourceClass: any) => sourceClass.id === raw) ? [raw] : [];
  };

  const keepMergeSourceClasses = (sourceIds: string[]) => {
    const sourceClasses = allSourceClasses.filter((sourceClass: any) => sourceIds.includes(sourceClass.id));
    if (sourceClasses.length === 0) return;

    const nextTargets = [...mergeTargetDrafts];
    const addedAttributeNames: Record<string, string> = {};
    const sourceTargetIds: Record<string, string> = {};

    sourceClasses.forEach((sourceClass: any) => {
      let target = nextTargets.find((candidate) => candidate.name.toLowerCase() === sourceClass.name.toLowerCase());
      if (!target) {
        target = {
          id: `merge-target-${Date.now()}-keep-${sourceClass.id}`,
          name: sourceClass.name,
          color: sourceClass.color || TAXONOMY_COLORS[nextTargets.length % TAXONOMY_COLORS.length],
        };
        nextTargets.push(target);
        addedAttributeNames[target.id] = `${sourceClass.name}_origin`;
      }
      sourceTargetIds[sourceClass.id] = target.id;
    });

    if (nextTargets.length !== mergeTargetDrafts.length) setMergeTargetDrafts(nextTargets);
    if (Object.keys(addedAttributeNames).length > 0) {
      setMergeTargetAttributeNames((previous) => ({ ...previous, ...addedAttributeNames }));
    }
    setMergeSourceTargetMap((previous) => ({ ...previous, ...sourceTargetIds }));
    setMergeSelectedSourceIds(new Set());
  };

  const updateMergeSourceSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    const container = mergeSourceListRef.current;
    const start = mergeSourceSelectionStartRef.current;
    if (!container || !start) return;

    const containerRect = container.getBoundingClientRect();
    const current = {
      x: event.clientX - containerRect.left + container.scrollLeft,
      y: event.clientY - containerRect.top + container.scrollTop,
    };
    const selection = {
      left: Math.min(start.x, current.x),
      top: Math.min(start.y, current.y),
      right: Math.max(start.x, current.x),
      bottom: Math.max(start.y, current.y),
    };
    if (selection.right - selection.left > 4 || selection.bottom - selection.top > 4) {
      mergeSourceSelectionMovedRef.current = true;
    }
    setMergeSourceSelectionRect({
      left: selection.left,
      top: selection.top,
      width: selection.right - selection.left,
      height: selection.bottom - selection.top,
    });

    const selectionViewport = {
      left: containerRect.left + selection.left - container.scrollLeft,
      right: containerRect.left + selection.right - container.scrollLeft,
      top: containerRect.top + selection.top - container.scrollTop,
      bottom: containerRect.top + selection.bottom - container.scrollTop,
    };
    const selectedIds = (Object.entries(mergeSourceRefs.current) as Array<[string, HTMLDivElement | null]>)
      .filter(([, element]) => {
        if (!element) return false;
        const cardRect = element.getBoundingClientRect();
        return cardRect.right >= selectionViewport.left
          && cardRect.left <= selectionViewport.right
          && cardRect.bottom >= selectionViewport.top
          && cardRect.top <= selectionViewport.bottom;
      })
      .map(([sourceId]) => sourceId);
    setMergeSelectedSourceIds(new Set(selectedIds));
  };

  const startMergeSourceSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('[data-merge-source-drag-handle]')) return;
    const container = mergeSourceListRef.current;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    mergeSourceSelectionStartRef.current = {
      x: event.clientX - containerRect.left + container.scrollLeft,
      y: event.clientY - containerRect.top + container.scrollTop,
    };
    mergeSourceSelectionMovedRef.current = false;
    mergeSuppressNextSourceClickRef.current = false;
    setMergeSourceSelectionRect({
      left: mergeSourceSelectionStartRef.current.x,
      top: mergeSourceSelectionStartRef.current.y,
      width: 0,
      height: 0,
    });
    setMergeSelectedSourceIds(new Set());
    container.setPointerCapture(event.pointerId);
  };

  const finishMergeSourceSelection = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!mergeSourceSelectionStartRef.current) return;
    updateMergeSourceSelection(event);
    mergeSuppressNextSourceClickRef.current = mergeSourceSelectionMovedRef.current;
    mergeSourceSelectionStartRef.current = null;
    mergeSourceSelectionMovedRef.current = false;
    setMergeSourceSelectionRect(null);
    if (mergeSourceListRef.current?.hasPointerCapture(event.pointerId)) {
      mergeSourceListRef.current.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    if (!showMergeWithAttr) return;
    const clearSelectionOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      mergeSourceSelectionStartRef.current = null;
      mergeSourceSelectionMovedRef.current = false;
      mergeSuppressNextSourceClickRef.current = false;
      setMergeSourceSelectionRect(null);
      setMergeSelectedSourceIds(new Set());
    };
    window.addEventListener('keydown', clearSelectionOnEscape);
    return () => window.removeEventListener('keydown', clearSelectionOnEscape);
  }, [showMergeWithAttr]);

  const mergeAssignedSourceCount = useMemo(
    () => allSourceClasses.filter((cls: any) => Boolean(mergeSourceTargetMap[cls.id])).length,
    [allSourceClasses, mergeSourceTargetMap],
  );
  const mappedSourceClasses = useMemo(
    () => allSourceClasses.filter((cls: any) => Boolean(mergeSourceTargetMap[cls.id])),
    [allSourceClasses, mergeSourceTargetMap],
  );
  const mergeMappingComplete = allSourceClasses.length > 0
    && mergeAssignedSourceCount === allSourceClasses.length
    && mergeTargetDrafts.length > 0
    && mergeTargetDrafts.every((target) => Object.values(mergeSourceTargetMap).includes(target.id));
  const mergeAttributeTargets = mergeTargetDrafts.filter((target) => !mergeDeletedTargetAttributeIds.has(target.id));
  const mergeAttributeNames = mergeAttributeMode === 'single'
    ? [mergeAttrName.trim()]
    : mergeAttributeTargets.map((target) => (mergeTargetAttributeNames[target.id] || '').trim());
  const mergeAttributeNamesValid = mergeAttributeNames.length > 0
    && mergeAttributeNames.every(Boolean)
    && new Set(mergeAttributeNames.map((name) => name.toLowerCase())).size === mergeAttributeNames.length;
  const getMergeAttributeValue = useCallback(
    (sourceClass: any) => mergeAttributeValueOverrides[sourceClass.id] ?? sourceClass.name,
    [mergeAttributeValueOverrides],
  );
  const getMergeNoneAttributeValue = useCallback(
    (target: MergeTargetDraft) => mergeTargetNoneValueOverrides[target.id] ?? 'none',
    [mergeTargetNoneValueOverrides],
  );
  const mergeAttributeValuesValid = mappedSourceClasses.length > 0
    && mappedSourceClasses.every((sourceClass: any) => getMergeAttributeValue(sourceClass).trim().length > 0)
    && (mergeAttributeMode === 'single'
      || mergeAttributeTargets.length > 0 && mergeAttributeTargets.every((target) => getMergeNoneAttributeValue(target).trim().length > 0));

  const executeMergeWithAttribute = async () => {
    const sourceClasses = mappedSourceClasses;
    if (!mergeMappingComplete || !mergeAttributeNamesValid || !mergeAttributeValuesValid) return;

    const sourceTargetPairs = sourceClasses.map((sourceClass: any) => ({
      sourceClass,
      target: mergeTargetDrafts.find((candidate) => candidate.id === mergeSourceTargetMap[sourceClass.id]),
    }));
    const attributeDefinitions = mergeAttributeMode === 'single'
      ? [{
          id: `attr-${Date.now()}-origin`,
          name: mergeAttributeNames[0],
          type: 'select',
           options: sourceClasses.map((cls: any) => getMergeAttributeValue(cls).trim()),
           defaultValue: sourceClasses[0] ? getMergeAttributeValue(sourceClasses[0]).trim() : '',
          applyToAll: true,
        }]
       : mergeAttributeTargets.map((target) => {
          const values = sourceTargetPairs
            .filter(({ target: assignedTarget }) => assignedTarget?.id === target.id)
            .map(({ sourceClass }) => getMergeAttributeValue(sourceClass).trim());
          const noneValue = getMergeNoneAttributeValue(target).trim();
          return {
            id: `attr-${Date.now()}-${target.id}`,
            name: mergeTargetAttributeNames[target.id].trim(),
            type: 'select',
            options: Array.from(new Set([...values, noneValue])),
            defaultValue: noneValue,
            applyToAll: true,
          };
        });
    const merges = sourceTargetPairs.map(({ sourceClass, target }) => {
      const attributes = mergeAttributeMode === 'single'
        ? { [mergeAttributeNames[0]]: getMergeAttributeValue(sourceClass).trim() }
        : Object.fromEntries(
             mergeAttributeTargets.map((candidate, index) => [
              mergeAttributeNames[index],
              candidate.id === target?.id
                ? getMergeAttributeValue(sourceClass).trim()
                : getMergeNoneAttributeValue(candidate).trim(),
            ]),
          );
      return {
        old_name: sourceClass.name,
        new_name: target?.name || sourceClass.name,
        attributes,
      };
    });
    const targetNames = mergeTargetDrafts.map((target) => target.name);
    const attributeNames = attributeDefinitions.map((attribute) => attribute.name);

    try {
      // Close the editor before starting the write so the shared progress bar
      // at the bottom of Annotation Manager remains visible.
      setShowMergeWithAttr(false);
      const safeSaveDirs = getSaveDirs();
      const mergeResult = await runTaxonomyWrite(
        'merge_with_attribute',
        { save_dirs: safeSaveDirs, merges },
        t('taxonomyDashboard.updatingLabelsAndAttributes', 'Updating labels and attributes'),
        true,
      );

      const targetClassIds: Record<string, string> = {};
      mergeTargetDrafts.forEach((target, index) => {
        const existing = taxonomyClasses.find((candidate: any) => candidate.name.toLowerCase() === target.name.toLowerCase());
        const targetId = existing?.id || `class-${Date.now()}-${index}`;
        targetClassIds[target.id] = targetId;
        if (!existing) {
          addTaxonomyClass({ id: targetId, name: target.name, color: target.color });
        }
      });
      upsertTaxonomyAttributes(attributeDefinitions);
      mergeTaxonomyClassesWithAttributes(merges);

      useStore.getState().setStatsCacheValid?.(false);
      // Advanced merge creates new attribute definitions and writes several
      // attribute keys at once. Reload the backend snapshot immediately so
      // Attribute statistics cannot remain on the pre-merge cache.
      moveTaxonomyProgressToStatistics();
      await loadStatistics(true);
      setShowMergeWithAttr(false);
      resetMergeWithAttributeDraft();
      setActiveTab('classes');
      setSelectedClassId(targetClassIds[mergeTargetDrafts[0]?.id] || null);

      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.updateComplete', 'Update complete'),
        description: t('taxonomyDashboard.mergeClassWithAttributeSummary', {
          count: merges.length,
          target: targetNames.join(', '),
          attr: attributeNames.join(', '),
          files: Number(mergeResult?.modified_files || 0),
          objects: Number(mergeResult?.total_objects || 0),
        }),
        result: createTaxonomyResult([
          {
            label: t('taxonomyDashboard.sourceClassesDetail'),
            value: sourceClasses.map((sourceClass: any) => sourceClass.name).join(', '),
          },
          { label: t('taxonomyDashboard.targetClassesDetail'), value: targetNames.join(', ') },
          { label: t('taxonomyDashboard.attributesDetail'), value: attributeNames.join(', ') },
          {
            label: t('taxonomyDashboard.changedFilesDetail'),
            value: String(mergeResult?.modified_files || 0),
          },
          {
            label: t('taxonomyDashboard.changedAnnotationsDetail'),
            value: String(mergeResult?.total_objects || 0),
          },
        ], t('taxonomyDashboard.mergeWithAttributeOperation')),
        confirmText: t('taxonomyDashboard.done'),
        hideCancel: true,
      });
    } catch (err: any) {
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.mergeFailed'),
        description: err.message,
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally {
      finishTaxonomyWrite();
    }
  };

  // 监听切换属性时，清空草稿
  useEffect(() => {
    setAttrDraft(null);
    setAttributeValueMerges({});
    setAttributeValueMergeSource(null);
    setAttributeValueMergeSelectedSources(new Set());
    setAttributeValueSelectionRect(null);
    setShowAttrDeleteConfirm(false);
    setShowAttributeValueManager(false);
    if (activeAttribute?.id === restoredAttributeIdRef.current) {
      restoredAttributeIdRef.current = null;
    } else if (activeAttribute?.id) {
      restoredAttributeValueRef.current = null;
      setSelectedAttributeValue(normalizeAttributeValue(activeAttribute.defaultValue));
    }
    setAttributeRenameValue(activeAttribute?.name || '');
  }, [activeAttribute?.id]);

  useEffect(() => {
    // 1. 修复：只拦截 null/undefined，【允许空数组通过】，否则新项目永远加不了 background！
    if (!taxonomyClasses) return;

    // 2. 检查是否已经存在任何大小写变体的 background
    const hasBackground = taxonomyClasses.some(
      (c: any) => c.name.trim().toLowerCase() === 'background'
    );
    
    // 3. 如果已经存在，或者当前组件生命周期内已经触发过，就跳过
    if (initRef.current || hasBackground) return;

    // 4. 执行添加
    initRef.current = true; 
    
    addTaxonomyClass({
      // 🌟 核心：使用固定 ID 字符串，防止重复
      id: 'system-default-background-class', 
      name: 'background',
      color: '#9CA3AF',
      description: 'System reserved class for soft-deleted items.',
    });
  }, [taxonomyClasses, addTaxonomyClass]);
  useEffect(() => {
    setStatsData(null);
    setStatsStatus('idle');
  }, [selectedSourcePath]);

  // Use a cheap file-metadata revision check before initializing statistics.
  // The annotation table itself reads the already-loaded in-memory snapshot,
  // so its first load remains local and does not trigger a JSON scan.
  useEffect(() => {
    const saveDirs = getStatisticsSaveDirs();
    if (saveDirs.length === 0) return;

    const initializationKey = saveDirs.join("\n");
    if (taxonomyInitializationKeyRef.current === initializationKey) return;
    taxonomyInitializationKeyRef.current = initializationKey;

    setAnnotationTableReloadToken((current) => current + 1);

    const initializeTaxonomyData = async () => {
      try {
        const cacheStatus = await getTaxonomyCacheStatus(saveDirs);
        const needsStatisticsReload = cacheStatus.cache_valid !== true;
        await loadStatistics(needsStatisticsReload, needsStatisticsReload);
      } catch (error) {
        // Keep compatibility with older backends that do not expose the
        // cache-status endpoint.
        console.warn('Taxonomy cache status unavailable; rebuilding statistics.', error);
        await loadStatistics(true, true);
      }
    };

    void initializeTaxonomyData();
  }, [folders, labelFolders, workspacePath, selectedSourcePath]);

  useEffect(() => {
    // The table is snapshot-based. Reload it once the read-only secondary
    // folder index is ready so the initial snapshot covers the full active
    // workspace set rather than only the main folder.
    if (secondaryLabelFolderIndex.ready) {
      setAnnotationTableReloadToken((current) => current + 1);
    }
  }, [secondaryLabelFolderIndex.ready]);

  useEffect(() => { 
    if (activeClass) { 
      setRenameValue(activeClass.name); 
      setMergeTargetId(MERGE_NONE_VALUE); 
      setShowClassDeleteConfirm(false); 
    } 
  }, [activeClass]);

  // 只要发现类别被彻底清空（比如刚调用了 resetProject），就把锁重置
  useEffect(() => {
    if (taxonomyClasses && taxonomyClasses.length === 0) {
      initRef.current = false;
    }
  }, [taxonomyClasses]);

  const loadStatistics = async (forceRefresh: boolean, showProgress = false) => {
    if (folders.length === 0) return;
    const { statsCacheValid } = useStore.getState() as any;
    if (!forceRefresh && statsCacheValid && statsData && statsSourceRef.current === selectedSourcePath) {
      setStatsStatus('done');
      return;
    }

    const requestId = ++statsRequestIdRef.current;
    const progressOperationKey = showProgress
      ? beginTaxonomyWrite(t('taxonomyDashboard.loadingStatistics', 'Loading statistics'))
      : null;
    const trackedOperationKey = progressOperationKey ?? processingOperationKeyRef.current;

    setStatsStatus('loading');
    try {
      const saveDirs = getStatisticsSaveDirs();
      const rawData = !showProgress && !forceRefresh
        ? await fetchProjectStatistics(saveDirs, false)
        : await runTaxonomyJob(
          'statistics',
          { save_dirs: saveDirs, force_refresh: forceRefresh },
          (job: TaxonomyJobState) => {
            setProcessingProgress((current) => {
              if (!current || current.operationKey !== trackedOperationKey) return current;
              return {
                ...current,
                current: job.current,
                total: job.total,
              };
            });
          },
        );
      if (requestId !== statsRequestIdRef.current) {
        if (progressOperationKey !== null) finishTaxonomyWrite();
        return;
      }
      
      // 🌟 核心修复 1：拦截后端数据，把不兼容的 'rectangle' 或 'Rectangle' 强制转为引擎识别的 'bbox'
      const dataStr = JSON.stringify(rawData).replace(/"rectangle"/gi, '"bbox"').replace(/"Rectangle"/g, '"bbox"');
      const data = JSON.parse(dataStr);
      
      statsSourceRef.current = selectedSourcePath;
      setStatsData(data);

      // 🌟 核心优化：智能感知默认 Tab
      if (data?.global?.shape_types) {
        const polyCount = data.global.shape_types['polygon'] || 0;
        const bboxCount = data.global.shape_types['bbox'] || 0;
        
        // 如果有多边形，优先多边形；如果没有多边形且有 bbox，则全线自动切到 bbox
        if (polyCount === 0 && bboxCount > 0) {
          setActiveShapeTab('bbox');
          setActiveClassShapeTab('bbox');
        } else {
          setActiveShapeTab('polygon');
          setActiveClassShapeTab('polygon');
        }
      }

      useStore.getState().setStatsCacheValid?.(false);
      setStatsStatus('done');
    } catch (e: any) { 
      if (requestId !== statsRequestIdRef.current) {
        if (progressOperationKey !== null) finishTaxonomyWrite();
        return;
      }
      console.error(e); 
      setStatsStatus('idle'); 
    }
    if (requestId === statsRequestIdRef.current) {
      useStore.getState().setStatsCacheValid?.(true);
    }
    if (progressOperationKey !== null) finishTaxonomyWrite();
  };

  const handleReload = () => {
    setAnnotationTableReloadToken((current) => current + 1);
    void loadStatistics(true, true);
  };

  // 旧版 stats_cache.json 没有属性值到场景的索引。打开属性详情时补做一次
  // 强制刷新，避免用户必须手动刷新统计才能看到 scenes involved。
  useEffect(() => {
    const hasAttributeDetails = !!(
      activeTab === 'attributes'
      && activeAttribute
      && statsData?.global?.attribute_details?.[activeAttribute.name]
    );
    const hasSceneIndex = !!statsData?.global?.attribute_value_stems;
    if (hasAttributeDetails && statsStatus === 'done' && !hasSceneIndex) {
      void loadStatistics(true);
    }
  }, [activeAttribute?.name, activeTab, statsData, statsStatus]);

  const handleAdd = (type: 'classes' | 'attributes') => {
    if (type === 'attributes') {
      setNewAttributeName('');
      setIsAddingAttribute(true);
    } else {
      // 🌟 打开输入模式
      setNewClassName('');
      setIsAddingClass(true);
    }
  };

  const commitNewAttribute = async () => {
    const name = newAttributeName.trim();
    if (!name) return;
    const operationStartTime = new Date().toISOString();
    const newId = `attr-${Date.now()}`;
    const defaultValue = 'none';
    addTaxonomyAttribute({
      id: newId,
      name,
      type: 'select',
      options: [defaultValue],
      defaultValue,
      applyToAll: true,
    });

    const state = useStore.getState() as any;
    const changedStems = new Set<string>();
    let changedAnnotationCount = 0;
    const updatedAnnotations = (state.annotations || []).map((annotation: any) => {
      const attributes = { ...(annotation.attributes || {}) };
      if (!Object.prototype.hasOwnProperty.call(attributes, name)) {
        attributes[name] = defaultValue;
        changedAnnotationCount += 1;
        if (annotation.stem) changedStems.add(String(annotation.stem));
        return { ...annotation, attributes };
      }
      return annotation;
    });
    if (changedStems.size > 0) {
      useStore.setState({
        annotations: updatedAnnotations,
        isAnnotationDirty: true,
        dirtyAnnotationStems: Array.from(new Set([
          ...(state.dirtyAnnotationStems || []),
          ...changedStems,
        ])),
      });
      useStore.getState().setStatsCacheValid?.(false);
    }

    setActiveTab('attributes');
    setSelectedAttributeId(newId);
    setIsAddingAttribute(false);

    if (changedStems.size === 0) {
      useStore.getState().setStatsCacheValid?.(false);
      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.addAttributeValuesSuccess', 'Attribute added'),
        result: {
          operation: t('taxonomyDashboard.addAttributeOperation', 'Add attribute'),
          startTime: operationStartTime,
          endTime: new Date().toISOString(),
          details: [
            { label: t('taxonomyDashboard.attributeDetail'), value: name },
            { label: t('taxonomyDashboard.defaultValueDetail'), value: defaultValue },
            { label: t('taxonomyDashboard.scenesDetail'), value: '0' },
            { label: t('taxonomyDashboard.annotationsDetail'), value: '0' },
          ],
        },
        confirmText: t('taxonomyDashboard.ok', 'OK'),
        hideCancel: true,
      });
      return;
    }

    const operationKey = beginTaxonomyWrite(
      t('taxonomyDashboard.addingAttributeValues', 'Adding attribute values'),
      true,
    );
    try {
      await saveDirtyAnnotations((current, total) => {
        setProcessingProgress((progress) => {
          if (!progress || progress.operationKey !== operationKey) return progress;
          return { ...progress, current, total };
        });
      });
      setAnnotationTableReloadToken((current) => current + 1);
      moveTaxonomyProgressToStatistics();
      await loadStatistics(true);
      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.addAttributeValuesSuccess', 'Attribute added'),
        result: {
          operation: t('taxonomyDashboard.addAttributeOperation', 'Add attribute'),
          startTime: operationStartTime,
          endTime: new Date().toISOString(),
          details: [
            { label: t('taxonomyDashboard.attributeDetail'), value: name },
            { label: t('taxonomyDashboard.defaultValueDetail'), value: defaultValue },
            { label: t('taxonomyDashboard.scenesDetail'), value: String(changedStems.size) },
            { label: t('taxonomyDashboard.annotationsDetail'), value: String(changedAnnotationCount) },
          ],
        },
        confirmText: t('taxonomyDashboard.ok', 'OK'),
        hideCancel: true,
      });
    } catch (error: any) {
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.addAttributeValuesFailed', 'Failed to save attribute values'),
        result: {
          operation: t('taxonomyDashboard.addAttributeOperation', 'Add attribute'),
          startTime: operationStartTime,
          endTime: new Date().toISOString(),
          details: [
            { label: t('taxonomyDashboard.attributeDetail'), value: name },
          ],
          note: error?.message || String(error),
        },
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally {
      finishTaxonomyWrite();
    }
  };

  const parseAttributeYaml = (text: string) => {
    const lines = text.split(/\r?\n/);
    const result: Record<string, string[]> = {};
    let currentKey = '';
    lines.forEach(line => {
      if (line.trim().startsWith('#') || !line.trim() || line.startsWith('attributes:')) return;
      const keyMatch = line.match(/^  ([a-zA-Z0-9_-]+):/);
      if (keyMatch) { currentKey = keyMatch[1]; result[currentKey] = []; } 
      else if (currentKey) {
        const valMatch = line.match(/^    - (.*)/);
        if (valMatch) result[currentKey].push(valMatch[1].trim());
      }
    });
    return result;
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isYaml = file.name.endsWith('.yaml') || file.name.endsWith('.yml');
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      let addedCount = 0;
      if (activeTab === 'attributes' && isYaml) {
        const parsedData = parseAttributeYaml(text);
        Object.entries(parsedData).forEach(([attrName, options]) => {
          if (!taxonomyAttributes.some((a: any) => a.name === attrName)) {
            addTaxonomyAttribute({ id: `attr-${Date.now()}-${addedCount}`, name: attrName, type: 'select', options, defaultValue: options[0] || '', applyToAll: true });
            addedCount++;
          }
        });
      } else if (activeTab === 'classes') {
        text.split(/\r?\n/).map(l => l.trim()).filter(l => l).forEach((line) => {
          if (!taxonomyClasses.some((c: any) => c.name === line)) {
            addTaxonomyClass({ id: `class-${Date.now()}-${addedCount}`, name: line, color: TAXONOMY_COLORS[(taxonomyClasses.length + addedCount) % TAXONOMY_COLORS.length] });
            addedCount++;
          }
        });
      } else { alert(t('taxonomyDashboard.importWrongFormat')); return; }
      alert(t('taxonomyDashboard.importSuccess', { count: addedCount }));
      if (fileInputRef.current) fileInputRef.current.value = ''; 
    };
    reader.readAsText(file);
  };

  // 使用全局确认弹窗执行类别合并。
  const requestMergeClass = async () => {
    if (!activeClass || !mergeTargetId || mergeTargetId === MERGE_NONE_VALUE || isProcessing) return;
    const targetClass = taxonomyClasses.find((c: any) => c.id === mergeTargetId);
    if (!targetClass) return;

    const sourceStats = statsData?.classes?.[activeClass.name] || {};
    const estimatedImages = Array.isArray(sourceStats.stems) ? sourceStats.stems.length : 0;
    const estimatedObjects = Number(sourceStats.total_objects || 0);

    const confirmed = await showDialog({
      type: 'warning',
      title: t('taxonomyDashboard.confirmMergeTitle', 'Confirm class merge?'),
      description: t('taxonomyDashboard.confirmMergeDesc', {
        source: activeClass.name,
        target: targetClass.name,
        images: estimatedImages,
        objects: estimatedObjects,
      }),
      confirmText: t('taxonomyDashboard.confirmMerge'),
      cancelText: t('common.cancel'),
    });

    if (confirmed) await executeMergeClass();
  };

  // 执行类别合并。
  const executeMergeClass = async () => {
    if (!activeClass || !mergeTargetId || mergeTargetId === MERGE_NONE_VALUE) return;
    const targetClass = taxonomyClasses.find((c: any) => c.id === mergeTargetId);
    if (!targetClass) return;

    try {
      const safeSaveDirs = getSaveDirs();
      const sourceStats = statsData?.classes?.[activeClass.name] || {};
      const estimatedImages = Array.isArray(sourceStats.stems) ? sourceStats.stems.length : 0;
      const estimatedObjects = Number(sourceStats.total_objects || 0);
      // 1. 后端合并：将所有标注从 old_name 改为 new_name
      const mergeResult = await runTaxonomyWrite(
        'merge_class',
        {
          save_dirs: safeSaveDirs,
          old_names: [activeClass.name],
          new_name: targetClass.name,
        },
        t('taxonomyDashboard.updatingClassLabels', 'Updating class labels'),
        true,
      );

      // 2. 本地标注重命名 (使用我们自定义的逻辑，避免销毁类)
      // 如果直接调用 store.mergeTaxonomyClasses，它会删掉源类
      // 所以我们针对 background 做特殊处理
      if (activeClass.name.toLowerCase() === 'background') {
        // 🌟 核心：手动更新本地标注的 label，但不删除 background 类
        const state = useStore.getState() as any;
        const updatedAnnotations = state.annotations.map((a: any) => 
          a.label === activeClass.name ? { ...a, label: targetClass.name } : a
        );
        // 使用 set 直接更新 store (假设你的 store 暴露了 set 接口，或者使用 updateAnnotation)
        // 这里最简单的方式是调用 updateAnnotation 循环，或者在 store 里加个专门的 reassign 方法
        // 临时方案：利用现有 merge 逻辑后立即加回 background
        mergeTaxonomyClasses([activeClass.name], targetClass.name); 
        
        // 立即加回 background
        addTaxonomyClass({
          id: activeClass.id,
          name: activeClass.name,
          color: activeClass.color,
          description: activeClass.description
        });
        
        setMergeTargetId(MERGE_NONE_VALUE);
      } else {
        // 普通类别：正常合并并销毁
        mergeTaxonomyClasses([activeClass.name], targetClass.name);
        setSelectedClassId(null);
      }
      
      useStore.getState().setStatsCacheValid?.(false);
      await refreshStats();
      const updatedImages = Number(
        mergeResult?.modified_images ?? mergeResult?.modified_files ?? estimatedImages,
      );
      const updatedObjects = Number(mergeResult?.modified_objects ?? estimatedObjects);
      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.updateComplete', 'Update complete'),
        description: t('taxonomyDashboard.mergeSuccessDesc', {
          target: targetClass.name,
          images: updatedImages,
          objects: updatedObjects,
        }),
        result: createTaxonomyResult([
          { label: t('taxonomyDashboard.sourceClassDetail'), value: activeClass.name },
          { label: t('taxonomyDashboard.targetClassDetail'), value: targetClass.name },
          { label: t('taxonomyDashboard.involvedScenesDetail'), value: String(updatedImages) },
          { label: t('taxonomyDashboard.changedAnnotationsDetail'), value: String(updatedObjects) },
        ], t('taxonomyDashboard.mergeClassOperation')),
        confirmText: t('taxonomyDashboard.done'),
        hideCancel: true,
      });
    } catch (err: any) {
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.mergeFailed'),
        description: t('taxonomyDashboard.mergeFailedMsg', { message: err.message }),
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally {
      finishTaxonomyWrite();
    }
  };

  // 🌟 1. 替换原有的 handleDeleteClass 为接收明确布尔值的执行函数
  const executeDeleteClass = async (isHardDelete: boolean) => {
      if (!activeClass) return;

      // 🌟 如果是硬删除，且还没到最后一级确认，就进入下一级
      if (isHardDelete && deleteStage < 2) {
        setDeleteStage((prev) => (prev + 1) as any);
        return;
      }
      
      // 如果是软删除，点击一次直接执行（或者你也可以给它加一级）
      
      try {
        const safeSaveDirs = getSaveDirs();
        const deleteResult = await runTaxonomyWrite(
          'delete_class',
          {
            save_dirs: safeSaveDirs,
            class_name: activeClass.name,
            hard_delete: isHardDelete,
          },
          t('taxonomyDashboard.updatingClassLabels', 'Updating class labels'),
          true,
        );
        
        deleteTaxonomyClass(activeClass.id, isHardDelete);
        await refreshStats();
        setSelectedClassId(null);
        setDeleteStage(0); // 重置状态

        useStore.getState().setStatsCacheValid?.(false);
        queueTaxonomyDialog({
          type: 'success',
          title: t('taxonomyDashboard.updateComplete', 'Update complete'),
          description: t('taxonomyDashboard.deleteClassSummary', {
            action: isHardDelete
              ? t('taxonomyDashboard.hardDeleted', 'hard-deleted')
              : t('taxonomyDashboard.softDeleted', 'soft-deleted'),
            name: activeClass.name,
            files: Number(deleteResult?.modified_files || 0),
            objects: Number(deleteResult?.modified_objects || 0),
          }),
          result: createTaxonomyResult([
            { label: t('taxonomyDashboard.classNameDetail'), value: activeClass.name },
            {
              label: t('taxonomyDashboard.actionDetail'),
              value: isHardDelete
                ? t('taxonomyDashboard.hardDeleted', 'hard-deleted')
                : t('taxonomyDashboard.softDeleted', 'soft-deleted'),
            },
            {
              label: t('taxonomyDashboard.changedFilesDetail'),
              value: String(deleteResult?.modified_files || 0),
            },
            {
              label: t('taxonomyDashboard.removedAnnotationsDetail'),
              value: String(deleteResult?.modified_objects || 0),
            },
          ], t('taxonomyDashboard.deleteClassOperation')),
          confirmText: t('taxonomyDashboard.done'),
          hideCancel: true,
        });
      } catch (err: any) { 
        queueTaxonomyDialog({
          type: 'danger',
          title: t('taxonomyDashboard.deleteFailed', { message: '' }).replace(/:\s*$/, ''),
          description: err.message,
          confirmText: t('taxonomyDashboard.ok'),
          hideCancel: true,
        });
      } finally { 
        finishTaxonomyWrite();
      }
    };

  // 🌟 新增：专门用于清除 background 标注的函数
  const executeCleanBackground = async () => {
    if (deleteStage < 1) {
      setDeleteStage(1);
      return;
    }
    try {
      const safeSaveDirs = getSaveDirs();
      
      // 1. 调用后端的删除接口，使用 hard_delete 物理抹除所有的 background 框
      const cleanResult = await runTaxonomyWrite(
        'delete_class',
        {
          save_dirs: safeSaveDirs,
          class_name: 'background',
          hard_delete: true,
        },
        t('taxonomyDashboard.updatingClassLabels', 'Updating class labels'),
        true,
      );
      
      // 2. 🌟 极速响应：清理本地 Store 中的标注，让画布上的框瞬间消失
      const state = useStore.getState() as any;
      const updatedAnnotations = state.annotations.filter((a: any) => a.label !== 'background');
      useStore.setState({ annotations: updatedAnnotations });
      
      // 3. 刷新统计大盘
      moveTaxonomyProgressToStatistics();
      await loadStatistics(true);
      setDeleteStage(0);
      useStore.getState().setStatsCacheValid?.(false);
      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.updateComplete', 'Update complete'),
        description: t('taxonomyDashboard.cleanBackgroundSummary', {
          files: Number(cleanResult?.modified_files || 0),
          objects: Number(cleanResult?.modified_objects || 0),
        }),
        result: createTaxonomyResult([
          { label: t('taxonomyDashboard.classNameDetail'), value: 'background' },
          {
            label: t('taxonomyDashboard.changedFilesDetail'),
            value: String(cleanResult?.modified_files || 0),
          },
          {
            label: t('taxonomyDashboard.removedAnnotationsDetail'),
            value: String(cleanResult?.modified_objects || 0),
          },
        ], t('taxonomyDashboard.cleanBackgroundOperation')),
        confirmText: t('taxonomyDashboard.done'),
        hideCancel: true,
      });
    } catch (err: any) { 
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.cleanFailed', { message: '' }).replace(/:\s*$/, ''),
        description: err.message,
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally { 
      finishTaxonomyWrite();
    }
  };

  const executeRenameAttribute = async () => {
    if (!activeAttribute) return;

    const oldName = activeAttribute.name;
    const newName = attributeRenameValue.trim();
    if (!newName) {
      openDialog({
        type: 'warning',
        title: t('taxonomyDashboard.attributeNameRequired', 'Attribute name required'),
        description: t('taxonomyDashboard.attributeNameRequiredDesc', 'Please enter an attribute name before confirming.'),
        confirmText: t('taxonomyDashboard.gotIt'),
        hideCancel: true,
      });
      return;
    }
    if (newName === oldName) return;

    const hasNameConflict = taxonomyAttributes.some(
      (attribute: any) => attribute.id !== activeAttribute.id
        && String(attribute.name).trim().toLowerCase() === newName.toLowerCase(),
    );
    if (hasNameConflict) {
      openDialog({
        type: 'warning',
        title: t('taxonomyDashboard.attributeNameExists', 'Attribute name already exists'),
        description: t('taxonomyDashboard.attributeNameExistsDesc', { name: newName }),
        confirmText: t('taxonomyDashboard.gotIt'),
        hideCancel: true,
      });
      return;
    }

    setIsRenamingAttribute(true);
    try {
      const result = await runTaxonomyWrite(
        'rename_attribute',
        {
          save_dirs: getSaveDirs(),
          old_name: oldName,
          new_name: newName,
        },
        t('taxonomyDashboard.updatingAttributeLabels', 'Updating attribute labels'),
        true,
      );

      const state = useStore.getState() as any;
      const updatedAnnotations = (state.annotations || []).map((annotation: any) => {
        if (!annotation.attributes || !(oldName in annotation.attributes)) return annotation;
        const nextAttributes = { ...annotation.attributes };
        if (!(newName in nextAttributes)) nextAttributes[newName] = nextAttributes[oldName];
        delete nextAttributes[oldName];
        return { ...annotation, attributes: nextAttributes };
      });
      useStore.setState({ annotations: updatedAnnotations });
      updateTaxonomyAttribute(activeAttribute.id, { name: newName });
      setAttributeRenameValue(newName);
      useStore.getState().setStatsCacheValid?.(false);
      moveTaxonomyProgressToStatistics();
      await loadStatistics(true);

      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.updateComplete', 'Update complete'),
        description: t('taxonomyDashboard.renameAttributeSummary', {
          old: oldName,
          new: newName,
          files: Number(result?.modified_files || 0),
          objects: Number(result?.renamed_shapes || 0),
        }),
        result: createTaxonomyResult([
          { label: t('taxonomyDashboard.oldAttributeDetail'), value: oldName },
          { label: t('taxonomyDashboard.newAttributeDetail'), value: newName },
          { label: t('taxonomyDashboard.changedFilesDetail'), value: String(result?.modified_files || 0) },
          { label: t('taxonomyDashboard.changedAnnotationsDetail'), value: String(result?.renamed_shapes || 0) },
        ], t('taxonomyDashboard.renameAttributeOperation')),
        confirmText: t('taxonomyDashboard.done'),
        hideCancel: true,
      });
    } catch (err: any) {
      setAttributeRenameValue(oldName);
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.attributeRenameFailed', { message: '' }).replace(/:\s*$/, ''),
        description: err.message,
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally {
      finishTaxonomyWrite();
      setIsRenamingAttribute(false);
    }
  };

  const mapAttributeValues = (
    sourceValues: string[],
    targetValue: string,
    currentOptions: string[],
  ) => {
    const target = String(targetValue || '').trim();
    const sources: string[] = Array.from(new Set<string>(sourceValues
      .map((value) => String(value || '').trim())
      .filter((value) => value && value !== target)));
    if (sources.length === 0 || !target) return;
    if (!currentOptions.some((option) => String(option).trim() === target)) return;
    const sourceSet = new Set<string>(sources);

    setAttributeValueMerges((previous) => {
      const next = { ...previous };
      // Keep every existing source pointed at a value that will remain after
      // the merge. This prevents a chain from ending at a removed value.
      Object.entries(next).forEach(([existingSource, existingTarget]) => {
        if (sourceSet.has(String(existingTarget))) next[existingSource] = target;
      });
      sources.forEach((source) => { next[source] = target; });
      return next;
    });
    setAttributeValueMergeSource(null);
    setAttributeValueMergeSelectedSources(new Set());
  };

  const unmapAttributeValue = (
    sourceValue: string,
  ) => {
    const source = String(sourceValue || '').trim();
    if (!source || !Object.prototype.hasOwnProperty.call(attributeValueMerges, source)) return;

    setAttributeValueMerges((previous) => {
      const next = { ...previous };
      delete next[source];
      return next;
    });
    setAttributeValueMergeSource(null);
    setAttributeValueMergeSelectedSources(new Set());
  };

  const deleteAttributeValue = (
    value: string,
    sourceOptions: string[],
    currentOptions: string[],
    currentDefault: string,
  ) => {
    const normalizedValue = String(value || '').trim();
    if (!normalizedValue) return;

    // If this value is a merge target, restore its sources before removing the
    // target so the draft never loses an unmapped value silently.
    const relatedSources = Object.entries(attributeValueMerges)
      .filter(([, target]) => target === normalizedValue)
      .map(([source]) => source);
    const draftOptions = currentOptions.filter((option) => String(option).trim() !== normalizedValue);
    const restoredOptions = [...draftOptions, ...relatedSources];
    const nextOptions = sourceOptions.filter((option) => (
      restoredOptions.some((candidate) => String(candidate).trim() === String(option).trim())
    ));
    restoredOptions.forEach((option) => {
      if (!nextOptions.some((candidate) => String(candidate).trim() === String(option).trim())) {
        nextOptions.push(option);
      }
    });

    setAttributeValueMerges((previous) => Object.fromEntries(
      Object.entries(previous).filter(([source, target]) => (
        source !== normalizedValue && target !== normalizedValue
      )),
    ));
    setAttrDraft({
      options: nextOptions,
      defaultValue: String(currentDefault).trim() === normalizedValue
        ? nextOptions[0] || ''
        : currentDefault,
    });
    setAttributeValueMergeSource(null);
    setAttributeValueMergeSelectedSources(new Set());
  };

  const handleAttributeOptionChange = (
    index: number,
    value: string,
    currentOptions: string[],
    currentDefault: string,
  ) => {
    const previousValue = String(currentOptions[index] || '').trim();
    const nextOptions = [...currentOptions];
    nextOptions[index] = value;
    setAttrDraft({
      options: nextOptions,
      defaultValue: currentDefault === currentOptions[index] ? value : currentDefault,
    });

    if (previousValue && previousValue !== value.trim()) {
      const nextValue = value.trim();
      setAttributeValueMerges((previousMerges) => {
        if (Object.keys(previousMerges).length === 0) return previousMerges;
        return Object.fromEntries(
          Object.entries(previousMerges)
            .map(([source, target]) => [
              source === previousValue ? nextValue : source,
              target === previousValue ? nextValue : target,
            ])
            .filter(([source, target]) => source !== target),
        );
      });
    }
  };

  // Apply either the value-settings draft or the merge draft. Keeping the
  // scopes separate prevents a merge confirmation from silently saving an
  // unrelated value-name edit (and vice versa).
  const executeApplyAttribute = async (scope: 'values' | 'merges') => {
    if (!activeAttribute) return;
    if (scope === 'values' && !attrDraft) return;
    if (scope === 'merges' && Object.keys(attributeValueMerges).length === 0) return;
    if (scope === 'merges' && attributeValueSettingsDirty) return;
    try {
      // Close the editor before starting the write so the shared progress bar
      // at the bottom of Annotation Manager remains visible.
      setShowAttributeValueManager(false);
      const safeSaveDirs = getSaveDirs();
      const currentPreviewStemBeforeEdit = previewStem ?? restoredPreviewStemRef.current;
      const currentValueBeforeEdit = selectedAttributeValue ?? restoredAttributeValueRef.current;
      const oldOptions = Array.isArray(activeAttribute.options)
        ? activeAttribute.options.map((value: any) => String(value).trim())
        : [];
      const draftOptions = attrDraft?.options.map((value) => String(value).trim()) || oldOptions;
      const mergeEntries = (Object.entries(attributeValueMerges) as Array<[string, string]>)
        .map(([source, target]) => [String(source).trim(), String(target).trim()] as [string, string])
        .filter(([source, target]) => source && target && source !== target);
      const mergeTargets = new Map(mergeEntries);
      const mergeSources = new Set(mergeEntries.map(([source]) => source));
      const nextOptions = scope === 'merges'
        ? draftOptions.filter((value) => !mergeSources.has(value))
        : draftOptions;
      const draftDefault = String(attrDraft?.defaultValue ?? activeAttribute.defaultValue ?? '').trim();
      const nextDefault = scope === 'merges'
        ? (mergeTargets.get(draftDefault) || draftDefault)
        : draftDefault;
      const automaticReplacements = scope === 'values'
        ? buildAttributeValueReplacements(oldOptions, nextOptions)
        : {};
      const explicitMerges: Record<string, string> = {};
      mergeEntries.forEach(([oldValue, newValue]) => {
        if (
          oldValue !== newValue
          && !nextOptions.includes(oldValue)
          && nextOptions.includes(newValue)
        ) {
          explicitMerges[oldValue] = newValue;
        }
      });
      const valueReplacements = scope === 'merges'
        ? explicitMerges
        : automaticReplacements;
      const selectedValueWasConfigured = Boolean(
        currentValueBeforeEdit && oldOptions.includes(currentValueBeforeEdit),
      );
      const selectedValueReplacement = currentValueBeforeEdit
        && Object.prototype.hasOwnProperty.call(valueReplacements, currentValueBeforeEdit)
        ? valueReplacements[currentValueBeforeEdit]
        : currentValueBeforeEdit;
      const selectedValueStillAvailable = Boolean(
        selectedValueReplacement
        && (!selectedValueWasConfigured || nextOptions.includes(selectedValueReplacement)),
      );
      const nextSelectedAttributeValue = selectedValueStillAvailable
        ? selectedValueReplacement
        : nextOptions[0] || null;

      // Keep the selected value stable while the backend/statistics refresh is
      // running. The scene is intentionally not pinned: the current scene may
      // no longer belong to the edited value, so the scene list will resolve
      // current -> previous -> first.
      attributeEditRestoreRef.current = {
        value: nextSelectedAttributeValue,
      };
      restoredAttributeValueRef.current = nextSelectedAttributeValue;
      restoredPreviewStemRef.current = currentPreviewStemBeforeEdit;
      
      // 1. 同步到所有后端的 JSON 文件
      const result = await runTaxonomyWrite(
        'apply_attribute',
        {
          save_dirs: safeSaveDirs,
          attribute_name: activeAttribute.name,
          new_default: nextDefault,
          old_default: activeAttribute.defaultValue,
          value_replacements: valueReplacements,
        },
        t('taxonomyDashboard.updatingAttributeLabels', 'Updating attribute labels'),
        true,
      );

      // 2. 更新本地 Store 中关于该 Attribute 的全局定义
      updateTaxonomyAttribute(activeAttribute.id, { 
        options: nextOptions,
        defaultValue: nextDefault,
      });

      // 3. 🌟 关键修复：同步更新 Store 里当前图片所有标注的值
      // 这样你在画布上看到的框才会立刻带上新默认值，无需刷新
      const state = useStore.getState();
      const updatedAnnotations = state.annotations.map((ann: any) => {
        const newAttrs = { ...(ann.attributes || {}) };
        const attributeName = activeAttribute.name;

        if (attributeName in newAttrs) {
          const currentKey = String(newAttrs[attributeName]).trim();
          if (Object.prototype.hasOwnProperty.call(valueReplacements, currentKey)) {
            newAttrs[attributeName] = valueReplacements[currentKey];
          }
        }
        
        // 如果标注没有这个属性，或者属性值等于旧的默认值，则更新它
        if (!(attributeName in newAttrs) || newAttrs[attributeName] === activeAttribute.defaultValue) {
          newAttrs[attributeName] = nextDefault;
        }
        
        return { ...ann, attributes: newAttrs };
      });

      // 强行把洗过一遍的标注数据塞回 Store
      useStore.setState({ annotations: updatedAnnotations }); 
      useStore.getState().setStatsCacheValid?.(false);
      setSelectedAttributeValue(nextSelectedAttributeValue);
      persistTaxonomyViewState({
        selectedAttributeValue: nextSelectedAttributeValue,
        previewStem: currentPreviewStemBeforeEdit,
        previousPreviewStem: previousPreviewStemRef.current,
      });
      moveTaxonomyProgressToStatistics();
      await loadStatistics(true);
      // Keep the explicit value as the final state after the refresh. The
      // scene state is owned by the current/previous scene resolver above.
      restoredAttributeValueRef.current = nextSelectedAttributeValue;
      setSelectedAttributeValue(nextSelectedAttributeValue);
      persistTaxonomyViewState({
        selectedAttributeValue: nextSelectedAttributeValue,
        previewStem: restoredPreviewStemRef.current,
        previousPreviewStem: previousPreviewStemRef.current,
      });
      attributeEditRestoreRef.current = null;
      if (scope === 'values') {
        setAttrDraft(null);
      } else {
        setAttributeValueMerges({});
        setAttributeValueMergeSource(null);
        setAttributeValueMergeSelectedSources(new Set());
        setAttributeValueSelectionRect(null);
      }
      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.updateComplete', 'Update complete'),
        description: t('taxonomyDashboard.applyAttributeSummary', {
          name: activeAttribute.name,
          files: Number(result?.modified_files || 0),
          objects: Number(result?.modified_objects || 0),
          values: Number(result?.replaced_values || 0),
        }),
        result: createTaxonomyResult([
          { label: t('taxonomyDashboard.attributeNameDetail'), value: activeAttribute.name },
          { label: t('taxonomyDashboard.changedFilesDetail'), value: String(result?.modified_files || 0) },
          { label: t('taxonomyDashboard.changedAnnotationsDetail'), value: String(result?.modified_objects || 0) },
          { label: t('taxonomyDashboard.changedValuesDetail'), value: String(result?.replaced_values || 0) },
        ], t('taxonomyDashboard.applyAttributeOperation')),
        confirmText: t('common.confirm'),
        hideCancel: true,
      });
    } catch (err: any) {
      attributeEditRestoreRef.current = null;
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.syncFailed', { message: '' }).replace(/:\s*$/, ''),
        description: err.message,
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally {
      finishTaxonomyWrite();
    }
  };

  // 🌟 新增：带二次确认的删除属性执行
  const executeDeleteAttribute = async () => {
    if (!activeAttribute) return;
    try {
      const safeSaveDirs = getSaveDirs();
      
      // 同步删除后端 JSON 里的该属性
      const deleteResult = await runTaxonomyWrite(
        'delete_attribute',
        { save_dirs: safeSaveDirs, attribute_name: activeAttribute.name },
        t('taxonomyDashboard.updatingAttributeLabels', 'Updating attribute labels'),
        true,
      );
      
      // 删本地 Store
      deleteTaxonomyAttribute(activeAttribute.id);
      await refreshStats();
      setSelectedAttributeId(null);
      useStore.getState().setStatsCacheValid?.(false);
      setShowAttrDeleteConfirm(false);
      queueTaxonomyDialog({
        type: 'success',
        title: t('taxonomyDashboard.updateComplete', 'Update complete'),
        description: t('taxonomyDashboard.deleteAttributeSummary', {
          name: activeAttribute.name,
          files: Number(deleteResult?.modified_files || 0),
          objects: Number(deleteResult?.removed_attributes || 0),
        }),
        result: createTaxonomyResult([
          { label: t('taxonomyDashboard.attributeNameDetail'), value: activeAttribute.name },
          { label: t('taxonomyDashboard.changedFilesDetail'), value: String(deleteResult?.modified_files || 0) },
          { label: t('taxonomyDashboard.removedAttributeEntriesDetail'), value: String(deleteResult?.removed_attributes || 0) },
        ], t('taxonomyDashboard.deleteAttributeOperation')),
        confirmText: t('common.confirm'),
        hideCancel: true,
      });
    } catch (err: any) {
      queueTaxonomyDialog({
        type: 'danger',
        title: t('taxonomyDashboard.deleteFailed', { message: '' }).replace(/:\s*$/, ''),
        description: err.message,
        confirmText: t('taxonomyDashboard.ok'),
        hideCancel: true,
      });
    } finally {
      finishTaxonomyWrite();
    }
  };
  // 排序后的 Classes
  const sortedClasses = [...taxonomyClasses].sort((a, b) => {
    if (classSortDir === 'manual') {
      return classOrder.indexOf(a.id) - classOrder.indexOf(b.id);
    }
    const cmp = a.name.localeCompare(b.name);
    return classSortDir === 'asc' ? cmp : -cmp;
  });

  // 排序后的 Attributes
  const sortedAttributes = [...taxonomyAttributes].sort((a, b) => {
    if (attrSortDir === 'manual') {
      return attributeOrder.indexOf(a.id) - attributeOrder.indexOf(b.id);
    }
    const cmp = a.name.localeCompare(b.name);
    return attrSortDir === 'asc' ? cmp : -cmp;
  });

  const overviewShapeRows = useMemo<DistributionRow[]>(() => {
    const entries = Object.entries(statsData?.global?.shape_types || {});
    const total = entries.reduce((sum, [, value]) => sum + Number(value || 0), 0);
    return entries
      .map(([label, value]) => ({
        label,
        count: Number(value || 0),
        share: total > 0 ? Number(value || 0) / total : 0,
      }))
      .sort((a, b) => b.count - a.count);
  }, [statsData]);

  const overviewClassRows = useMemo<DistributionRow[]>(() => {
    const entries = sortedClasses.map((taxonomyClass: any) => {
      const classStats = statsData?.classes?.[taxonomyClass.name] || {};
      return {
        label: taxonomyClass.name,
        secondary: String((classStats.stems || []).length),
        count: Number(classStats.total_objects || 0),
        share: 0,
      };
    });
    const total = entries.reduce((sum, row) => sum + row.count, 0);
    return entries.map((row) => ({ ...row, share: total > 0 ? row.count / total : 0 }));
  }, [sortedClasses, statsData]);

  const overviewAttributeDetails = statsData?.global?.attribute_details || {};
  const overviewAttributeNames = useMemo(
    () => Object.keys(overviewAttributeDetails),
    [overviewAttributeDetails],
  );

  const overviewAttributeRows = useMemo<DistributionRow[]>(() => (
    overviewAttributeNames.flatMap((attributeName) => {
      const entries = Object.entries(overviewAttributeDetails[attributeName] || {});
      const total = entries.reduce((sum, [, value]) => sum + Number(value || 0), 0);
      return entries.map(([label, value]) => ({
        group: attributeName,
        label,
        count: Number(value || 0),
        share: total > 0 ? Number(value || 0) / total : 0,
      }));
    })
  ), [overviewAttributeDetails, overviewAttributeNames]);

  const overviewAttributeSeries = useMemo<DistributionSeries[]>(() => (
    overviewAttributeNames.flatMap((attributeName, attributeIndex) => (
      Object.entries(overviewAttributeDetails[attributeName] || {}).map(([value, count], valueIndex) => ({
        label: `${attributeName}: ${value}`,
        count: Number(count || 0),
        color: DISTRIBUTION_COLORS[(attributeIndex + valueIndex) % DISTRIBUTION_COLORS.length],
      }))
    ))
      .sort((a, b) => b.count - a.count)
  ), [overviewAttributeDetails, overviewAttributeNames]);
  const overviewAttributeValues = overviewAttributeNames.flatMap((attributeName) => (
    Object.keys(overviewAttributeDetails[attributeName] || {})
  ));
  const overviewAttributeIsNumeric = overviewAttributeValues.length > 0
    && overviewAttributeValues.every((value) => value !== '(empty)' && value.trim() !== '' && Number.isFinite(Number(value)));

  return (
    <div className="flex flex-col h-full bg-neutral-50 dark:bg-neutral-950 overflow-hidden relative">
      <input type="file" accept=".txt,.yaml,.yml" ref={fileInputRef} className="hidden" onChange={handleImportFile} />
      
      <div className="flex-1 flex overflow-hidden">
        {/* ================= 1. 左侧可收纳导航树 ================= */}
        <div className={`relative shrink-0 transition-[width] duration-200 ${leftNavCollapsed ? 'w-6' : 'w-64'}`}>
          {leftNavCollapsed ? (
            <button
              type="button"
              onClick={() => setLeftNavCollapsed(false)}
              className="flex h-full w-6 items-center justify-center border-r border-neutral-200 bg-neutral-100 transition-colors hover:bg-neutral-200 dark:border-neutral-800 dark:bg-neutral-900 dark:hover:bg-neutral-800"
              title={t('taxonomyDashboard.expandNavigation', 'Expand navigation')}
              aria-label={t('taxonomyDashboard.expandNavigation', 'Expand navigation')}
            >
              <ChevronRight className="h-4 w-4 text-neutral-500" />
            </button>
          ) : (
          <>
          <div className="w-64 flex h-full flex-col border-r border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
           <div className="flex-1 overflow-y-auto p-3 custom-scrollbar space-y-1">
            <Button variant={activeTab === 'overview' ? 'secondary' : 'ghost'} 
                    onClick={() => { setActiveTab('overview'); setSelectedClassId(null); setSelectedAttributeId(null); }} 
                    className={`w-full justify-start h-10 font-bold transition-all ${activeTab === 'overview' ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 ring-1 ring-blue-200 dark:ring-blue-800' : ''}`}>
              <LayoutDashboard className="w-4 h-4 mr-2"/> {t('taxonomyDashboard.globalOverview')}
            </Button>
            <Button
              variant={activeTab === 'annotationTable' ? 'secondary' : 'ghost'}
              onClick={() => { setActiveTab('annotationTable'); setSelectedClassId(null); setSelectedAttributeId(null); setAnnotationTableLoading(true); }}
              className={`w-full justify-start h-10 font-bold transition-all ${activeTab === 'annotationTable' ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 ring-1 ring-blue-200 dark:ring-blue-800' : ''}`}
            >
              <Table2 className="w-4 h-4 mr-2" /> {t('taxonomyDashboard.annotationTable', 'Annotation Table')}
            </Button>

            <Button
              variant="ghost"
              onClick={() => setExpanded((previous) => ({ ...previous, taxonomy: !previous.taxonomy }))}
              className={`w-full justify-start h-10 px-3 font-bold transition-all ${expanded.taxonomy ? 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200' : 'text-neutral-600 dark:text-neutral-400'}`}
              aria-expanded={expanded.taxonomy}
            >
              <Layers className="w-4 h-4 mr-2 text-blue-500" />
              <span className="truncate">{t('taxonomy.taxonomyManager', 'Taxonomy Manager')}</span>
              <span className="ml-auto flex items-center">
                {expanded.taxonomy ? <ChevronDown className="w-4 h-4 text-neutral-400" /> : <ChevronRight className="w-4 h-4 text-neutral-400" />}
              </span>
            </Button>

            {expanded.taxonomy && (
              <div className="ml-3 mt-1 border-l-2 border-neutral-100 dark:border-neutral-800 pl-2 space-y-3">
            {/* --- Classes --- */}
            <div>
              <div className="flex items-center justify-between cursor-pointer p-1.5 group rounded hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors" onClick={() => setExpanded(p => ({...p, classes: !p.classes}))}>
                <span className="text-xs font-black text-neutral-600 dark:text-neutral-300 uppercase tracking-wider flex items-center">
                  <span className="mr-2 inline-flex shrink-0 items-center gap-0.5" aria-hidden="true">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#ff3b30] shadow-sm ring-1 ring-black/10" />
                    <span className="h-1.5 w-1.5 rounded-full bg-[#34c759] shadow-sm ring-1 ring-black/10" />
                    <span className="h-1.5 w-1.5 rounded-full bg-[#007aff] shadow-sm ring-1 ring-black/10" />
                  </span>
                  {t('taxonomy.classes')}
                </span>
                <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                  <button onClick={() => { 
                      const next = classSortDir === 'asc' ? 'desc' : classSortDir === 'desc' ? 'manual' : 'asc';
                      setClassSortDir(next);
                      if (next === 'asc') {
                        const newOrder = [...taxonomyClasses]
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map(c => c.id);
                        setClassOrder(newOrder);
                      } else if (next === 'desc') {
                        const newOrder = [...taxonomyClasses]
                          .sort((a, b) => b.name.localeCompare(a.name))
                          .map(c => c.id);
                        setClassOrder(newOrder);
                      }
                    }}
                    className="w-5 h-5 flex items-center justify-center rounded hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-400"
                    title={classSortDir === 'asc' ? 'A→Z' : classSortDir === 'desc' ? 'Z→A' : t('common.manual')}
                  >
                    {classSortDir === 'asc' ? '↑' : classSortDir === 'desc' ? '↓' : '↕'}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setExpanded((previous) => ({ ...previous, classes: !previous.classes }));
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                    title={expanded.classes ? t('taxonomyDashboard.collapse', 'Collapse') : t('taxonomyDashboard.expand', 'Expand')}
                    aria-label={expanded.classes ? t('taxonomyDashboard.collapse', 'Collapse') : t('taxonomyDashboard.expand', 'Expand')}
                  >
                    {expanded.classes ? <ChevronDown className="w-4 h-4"/> : <ChevronRight className="w-4 h-4"/>}
                  </button>
                </div>
              </div>
              {expanded.classes && (
                <div className="mt-1 ml-3 border-l-2 border-neutral-100 dark:border-neutral-800 pl-2 space-y-0.5">
                  {Array.from(new Map(sortedClasses.map((c: any) => [c.id, c])).values())
                    .map((cls: any, index: number) => (
                      <div 
                        key={`${cls.id}-${index}`}
                        draggable  // 🌟 加拖拽
                        onDragStart={(e) => { e.dataTransfer.setData('text/plain', cls.id); }}
                        onDragOver={(e) => { e.preventDefault(); }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const sourceId = e.dataTransfer.getData('text/plain');
                          const newOrder = classOrder.filter(id => id !== sourceId);
                          const targetIdx = classOrder.indexOf(cls.id);
                          newOrder.splice(targetIdx, 0, sourceId);
                          setClassOrder(newOrder);
                          setClassSortDir('manual');
                        }}
                        onClick={() => { setActiveTab('classes'); setSelectedClassId(cls.id); }} 
                        className={`flex items-center p-2 rounded-md text-xs cursor-pointer transition-colors ${selectedClassId === cls.id && activeTab === 'classes' ? 'bg-neutral-100 dark:bg-neutral-800 font-bold shadow-sm' : 'hover:bg-neutral-50 dark:hover:bg-neutral-800/50 text-neutral-600 dark:text-neutral-400'}`}
                      >
                        <div className="w-2.5 h-2.5 rounded-full mr-2.5 shrink-0 shadow-sm" style={{ backgroundColor: cls.color }} />
                        <span className="truncate flex-1">{cls.name}</span>
                      </div>
                  ))}
                  {/* 干净排版的行动按钮 */}
                  <div className="flex gap-2 mt-3 mb-1 pr-1">
                    {isAddingClass ? (
                      <>
                        <Input
                          autoFocus
                          value={newClassName}
                          onChange={(e) => setNewClassName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              const name = newClassName.trim();
                              if (name) {
                                const newId = `class-${Date.now()}`;
                                addTaxonomyClass({ id: newId, name, color: TAXONOMY_COLORS[taxonomyClasses.length % TAXONOMY_COLORS.length] });
                                setActiveTab('classes');
                                setSelectedClassId(newId);
                              }
                              setIsAddingClass(false);
                            }
                            if (e.key === 'Escape') setIsAddingClass(false);
                          }}
                          placeholder={t('taxonomyDashboard.classNamePlaceholder')}
                          className="h-7 text-xs flex-1"
                        />
                        <Button size="sm" className="h-7 px-2 text-[10px] shrink-0" onClick={() => {
                          const name = newClassName.trim();
                          if (name) {
                            const newId = `class-${Date.now()}`;
                            addTaxonomyClass({ id: newId, name, color: TAXONOMY_COLORS[taxonomyClasses.length % TAXONOMY_COLORS.length] });
                            setActiveTab('classes');
                            setSelectedClassId(newId);
                          }
                          setIsAddingClass(false);
                        }}>
                          <Check className="w-3 h-3" />
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 w-7 p-0 shrink-0" onClick={() => setIsAddingClass(false)}>
                          <X className="w-3 h-3" />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button variant="outline" disabled={isReadOnlySource} className="h-7 text-[10px] flex-1 border-blue-200 text-blue-700 hover:bg-blue-50 dark:border-blue-900 dark:text-blue-400 bg-transparent" onClick={() => handleAdd('classes')}>
                          <Plus className="w-3 h-3 mr-1"/> {t('common.add')}
                        </Button>
                        <Button variant="outline" className="h-7 text-[10px] flex-1 border-neutral-200 text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 bg-transparent" disabled={isReadOnlySource} onClick={() => { setActiveTab('classes'); fileInputRef.current?.click(); }}>
                          <Download className="w-3 h-3 mr-1"/> {t('common.import')}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* --- Attributes --- */}
            <div>
              <div className="flex items-center justify-between cursor-pointer p-1.5 group rounded hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors" onClick={() => setExpanded(p => ({...p, attributes: !p.attributes}))}>
                <span className="text-xs font-black text-neutral-600 dark:text-neutral-300 uppercase tracking-wider flex items-center">
                  <span
                    className="mr-2 h-3.5 w-3.5 shrink-0 rounded-sm border border-black/10 shadow-sm"
                    style={{ backgroundColor: ATTRIBUTE_COLUMN_PALETTE[0] }}
                  />
                  {t('taxonomy.attributes')}
                </span>
                <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                  <button onClick={() => { 
                      const next = attrSortDir === 'asc' ? 'desc' : attrSortDir === 'desc' ? 'manual' : 'asc';
                      setAttrSortDir(next);
                      if (next === 'asc') {
                        const newOrder = [...taxonomyAttributes]
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map(a => a.id);
                        setAttributeOrder(newOrder);
                      } else if (next === 'desc') {
                        const newOrder = [...taxonomyAttributes]
                          .sort((a, b) => b.name.localeCompare(a.name))
                          .map(a => a.id);
                        setAttributeOrder(newOrder);
                      }
                    }}
                    className="w-5 h-5 flex items-center justify-center rounded hover:bg-neutral-200 dark:hover:bg-neutral-700 text-neutral-400"
                    title={attrSortDir === 'asc' ? 'A→Z' : attrSortDir === 'desc' ? 'Z→A' : 'Manual'}
                  >
                    {attrSortDir === 'asc' ? '↑' : attrSortDir === 'desc' ? '↓' : '↕'}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      setExpanded((previous) => ({ ...previous, attributes: !previous.attributes }));
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                    title={expanded.attributes ? t('taxonomyDashboard.collapse', 'Collapse') : t('taxonomyDashboard.expand', 'Expand')}
                    aria-label={expanded.attributes ? t('taxonomyDashboard.collapse', 'Collapse') : t('taxonomyDashboard.expand', 'Expand')}
                  >
                    {expanded.attributes ? <ChevronDown className="w-4 h-4"/> : <ChevronRight className="w-4 h-4"/>}
                  </button>
                </div>
              </div>
              {expanded.attributes && (
                <div className="mt-1 ml-3 border-l-2 border-neutral-100 dark:border-neutral-800 pl-2 space-y-0.5">
                  {sortedAttributes.map((attr: any) => (
                    <div key={attr.id} 
                      draggable
                      onDragStart={(e) => { e.dataTransfer.setData('text/plain', attr.id); }}
                      onDragOver={(e) => { e.preventDefault(); }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const sourceId = e.dataTransfer.getData('text/plain');
                        const newOrder = attributeOrder.filter(id => id !== sourceId);
                        const targetIdx = attributeOrder.indexOf(attr.id);
                        newOrder.splice(targetIdx, 0, sourceId);
                        setAttributeOrder(newOrder);
                        setAttrSortDir('manual'); 
                      }}
                      onClick={() => handleAttributeSelection(attr.id)}
                      className={`flex items-center p-2 rounded-md text-xs cursor-pointer transition-colors ${selectedAttributeId === attr.id && activeTab === 'attributes' ? 'bg-neutral-100 dark:bg-neutral-800 font-bold shadow-sm' : 'hover:bg-neutral-50 dark:hover:bg-neutral-800/50 text-neutral-600 dark:text-neutral-400'}`}>
                      <span
                        className="mr-2.5 h-3 w-3 shrink-0 rounded-sm border border-black/10 shadow-sm"
                        style={{ backgroundColor: ATTRIBUTE_COLUMN_PALETTE[Math.max(0, taxonomyAttributes.findIndex((item: any) => item.id === attr.id)) % ATTRIBUTE_COLUMN_PALETTE.length] }}
                      />
                      <span className="truncate flex-1">{attr.name}</span>
                    </div>
                  ))}
                  <div className="flex gap-2 mt-3 mb-1 pr-1">
                    {isAddingAttribute ? (
                      <>
                        <Input
                          autoFocus
                          value={newAttributeName}
                          onChange={(event) => setNewAttributeName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') void commitNewAttribute();
                            if (event.key === 'Escape') setIsAddingAttribute(false);
                          }}
                          placeholder={t('workspace.attributeName', 'Attribute name')}
                          className="h-7 flex-1 text-xs"
                        />
                        <Button size="sm" className="h-7 px-2 text-[10px] shrink-0" onClick={() => void commitNewAttribute()} disabled={!newAttributeName.trim()}>
                          <Check className="w-3 h-3" />
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 w-7 p-0 shrink-0" onClick={() => setIsAddingAttribute(false)}>
                          <X className="w-3 h-3" />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button variant="outline" disabled={isReadOnlySource} className="h-7 text-[10px] flex-1 border-blue-200 text-blue-700 hover:bg-blue-50 dark:border-blue-900 dark:text-blue-400 bg-transparent" onClick={() => handleAdd('attributes')}>
                          <Plus className="w-3 h-3 mr-1"/> {t('common.add')}
                        </Button>
                        <Button variant="outline" className="h-7 text-[10px] flex-1 border-neutral-200 text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 bg-transparent" disabled={isReadOnlySource} onClick={() => { setActiveTab('attributes'); fileInputRef.current?.click(); }}>
                          <Download className="w-3 h-3 mr-1"/> {t('common.import')}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLeftNavCollapsed(true)}
            className="absolute top-2 -right-3 z-20 flex h-6 w-6 items-center justify-center rounded-full border border-neutral-200 bg-white shadow-sm transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:hover:bg-neutral-700"
            title={t('taxonomyDashboard.collapseNavigation', 'Collapse navigation')}
            aria-label={t('taxonomyDashboard.collapseNavigation', 'Collapse navigation')}
          >
            <ChevronLeft className="h-3.5 w-3.5 text-neutral-500" />
          </button>
          </>
          )}
        </div>

        {/* ================= 2. 右侧主体区 ================= */}
        
        {/* 🌟 模式 A：Overview 纯粹大盘展示 */}
        {activeTab === 'overview' && (
          <div className="flex-1 flex flex-col overflow-hidden bg-neutral-100/50 dark:bg-neutral-950/30">
           {/* 🌟 核心修复：外层使用 flex flex-col gap-4，子元素使用 shrink-0，彻底避免重叠 */}
            <div className="flex-1 overflow-y-auto p-3 custom-scrollbar flex flex-col gap-3">
              {statsStatus === 'idle' && !statsData && (
                <div className="flex flex-col items-center justify-center py-20 text-neutral-400 shrink-0">
                  <Activity className="w-12 h-12 mb-4 opacity-20" />
                  <p>{t('taxonomyDashboard.clickToGenerate')}</p>
                </div>
              )}

              {statsData?.global && (
                <>
                  <section className="flex min-h-[220px] max-h-[560px] shrink-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
                    <div className="flex min-h-10 items-center justify-between gap-3 border-b border-neutral-100 px-3 py-1.5 dark:border-neutral-800">
                      <nav className="flex min-w-0 items-center gap-1" role="tablist" aria-label={t('taxonomyDashboard.distribution')}>
                      {[
                        { id: 'shape' as const, label: t('taxonomyDashboard.shape') },
                        { id: 'class' as const, label: t('taxonomyDashboard.class') },
                        { id: 'attribute' as const, label: t('taxonomyDashboard.attribute') },
                      ].map(({ id, label }) => (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={overviewDistributionTab === id}
                          onClick={() => setOverviewDistributionTab(id)}
                          className={`flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm font-bold transition-colors ${overviewDistributionTab === id ? 'border-blue-500 text-blue-600 dark:text-blue-400' : 'border-transparent text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200'}`}
                        >
                          <span className="truncate">{label}</span>
                        </button>
                      ))}
                      </nav>

                      <div className="flex shrink-0 items-center gap-2">
                        <h3 className="text-sm font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-200">
                          {t('taxonomyDashboard.distribution')}
                        </h3>
                      </div>
                    </div>

                    <div className="overflow-x-auto p-2 custom-scrollbar">
                        {overviewDistributionTab === 'shape' && (
                          <DistributionPanel
                            rows={overviewShapeRows}
                            columns={[
                              { key: 'label', label: t('taxonomyDashboard.shape') },
                              { key: 'count', label: t('taxonomyDashboard.count') },
                              { key: 'share', label: t('taxonomyDashboard.share') },
                            ]}
                            series={overviewShapeRows.map((row, index) => ({
                              label: row.label,
                              count: row.count,
                              color: DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
                            }))}
                          />
                        )}

                        {overviewDistributionTab === 'class' && (
                          <DistributionPanel
                            rows={overviewClassRows}
                            columns={[
                              { key: 'label', label: t('taxonomyDashboard.className') },
                              { key: 'secondary', label: t('taxonomyDashboard.images') },
                              { key: 'count', label: t('taxonomyDashboard.count') },
                              { key: 'share', label: t('taxonomyDashboard.share') },
                            ]}
                            series={overviewClassRows.map((row, index) => ({
                              label: row.label,
                              count: row.count,
                              color: DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
                            }))}
                          />
                        )}

                        {overviewDistributionTab === 'attribute' && (
                          <DistributionPanel
                            rows={overviewAttributeRows}
                            columns={[
                              { key: 'group', label: t('taxonomyDashboard.attribute') },
                              { key: 'label', label: t('taxonomyDashboard.value') },
                              { key: 'count', label: t('taxonomyDashboard.count') },
                              { key: 'share', label: t('taxonomyDashboard.share') },
                            ]}
                            series={overviewAttributeSeries}
                            includeHistogram={overviewAttributeIsNumeric}
                            attributeDetails={overviewAttributeDetails}
                          />
                        )}
                    </div>
                  </section>

                  {/* --- 下半部分：Shape 专属 Tab 与 Seaborn 风格图表 --- */}
                  <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl shadow-sm flex overflow-hidden min-h-[600px] shrink-0">
                    
                    {/* 1. 左侧：Shape 垂直导航栏 */}
                    <div className="w-44 border-r border-neutral-200 dark:border-neutral-800 bg-neutral-50/50 dark:bg-neutral-950/20 flex flex-col p-3 gap-1 shrink-0">
                      <h4 className="text-sm font-black text-neutral-800 dark:text-neutral-100 uppercase tracking-wider mb-3 px-2">
                        {t('taxonomyDashboard.geometryFilter')}
                      </h4>
                      
                      {/* 定义所有支持的几何类型及其状态 */}
                      {[
                        { id: 'bbox', label: t('taxonomyDashboard.boundingBox'), implemented: true },
                        { id: 'polygon', label: t('taxonomyDashboard.polygon'), implemented: true },
                        { id: 'point', label: t('taxonomyDashboard.point'), implemented: false },
                        { id: 'linestrip', label: t('taxonomyDashboard.lineStrip'), implemented: false },
                        { id: 'ellipse', label: t('taxonomyDashboard.ellipseCircle'), implemented: false },
                        { id: 'rbbox', label: t('taxonomyDashboard.rotatedBox'), implemented: false },
                        { id: 'cuboid', label: t('taxonomyDashboard.cuboid3d'), implemented: false },
                      ].map((item) => {
                        const count = statsData.global.shape_types[item.id] || 0;
                        const isActive = activeShapeTab === item.id;
                        
                        return (
                          <button 
                            key={item.id}
                            onClick={() => setActiveShapeTab(item.id as any)} 
                            className={`group text-left px-3 py-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-between ${
                              isActive 
                                ? 'bg-white dark:bg-neutral-800 text-blue-600 dark:text-blue-400 shadow-sm ring-1 ring-neutral-200 dark:ring-neutral-700' 
                                : 'text-neutral-500 hover:bg-neutral-200/50 dark:text-neutral-400 dark:hover:bg-neutral-800/50'
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              {item.label}
                              {!item.implemented && (
                                <span className="text-[8px] px-1 bg-neutral-200 dark:bg-neutral-800 text-neutral-400 rounded-sm font-normal">{t('taxonomyDashboard.wip')}</span>
                              )}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded ${
                                isActive ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-600' : 'bg-neutral-100 dark:bg-neutral-900 text-neutral-400'
                              }`}>
                                {count}
                              </span>
                              {isActive && <ChevronRight className="w-3.5 h-3.5" />}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    
                    {/* 2. 右侧：内容展示区 */}
                    <div className="flex-1 p-8 overflow-y-auto custom-scrollbar bg-white dark:bg-neutral-900">
                      {/* 检查当前 Tab 是否已实现 */}
                      {['bbox', 'polygon'].includes(activeShapeTab) ? (
                        statsData.shapes && statsData.shapes[activeShapeTab] ? (
                          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 animate-in fade-in slide-in-from-right-4">
                            {/* 🌟 修复：每个图表外层套一个独立的卡片，增加 min-w-0 防止文字撑爆容器 */}
                            <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden">
                              <AxisBarChart 
                                title={`${t('taxonomyDashboard.boxesPerImage')} (${activeShapeTab.toUpperCase()})`}
                                xLabel={t('taxonomyDashboard.objectsCount')} yLabel={t('taxonomyDashboard.images')}
                                colorClass="bg-purple-500/60"
                                data={statsData.shapes[activeShapeTab].box_number_distribution} 
                              />
                            </div>
                            
                            <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden">
                              <AxisBarChart 
                                title={`${t('taxonomyDashboard.areaDistribution')} (${activeShapeTab.toUpperCase()})`}
                                xLabel={t('taxonomyDashboard.relativeArea')} yLabel={t('taxonomyDashboard.objects')}
                                colorClass="bg-blue-500/60"
                                data={statsData.shapes[activeShapeTab].area_distribution} 
                              />
                            </div>
                            
                            <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden">
                              <AxisBarChart 
                                title={`${t('taxonomyDashboard.shapeRate')} (${activeShapeTab.toUpperCase()})`}
                                xLabel={t('taxonomyDashboard.aspectRatio')} yLabel={t('taxonomyDashboard.objects')}
                                colorClass="bg-teal-500/60"
                                data={statsData.shapes[activeShapeTab].shape_rate_distribution} 
                              />
                            </div>
                            
                            <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden flex justify-center">
                              <JointPlotHeatmap 
                                title={`${t('taxonomyDashboard.spatialJointDist')} (${activeShapeTab.toUpperCase()})`}
                                matrix={statsData.shapes[activeShapeTab].heatmap_center?.flat().reduce((rows:any, key:any, index:number) => (index % 10 == 0 ? rows.push([key]) : rows[rows.length-1].push(key)) && rows, [])} 
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="h-full flex flex-col items-center justify-center text-neutral-400 opacity-50">
                            <Activity className="w-12 h-12 mb-4 animate-pulse" />
                            <p>{t('taxonomyDashboard.calculatingMetrics', { shape: activeShapeTab })}</p>
                          </div>
                        )
                      ) : (
                        /* 🌟 未实现页面的优雅占位符 */
                        <div className="h-full flex flex-col items-center justify-center space-y-4 animate-in fade-in zoom-in-95">
                          <div className="w-20 h-20 rounded-full bg-neutral-50 dark:bg-neutral-800 flex items-center justify-center border border-dashed border-neutral-200 dark:border-neutral-700">
                             <Settings className="w-10 h-10 text-neutral-300 dark:text-neutral-600 animate-spin-slow" />
                          </div>
                          <div className="text-center">
                            <h3 className="text-lg font-black text-neutral-700 dark:text-neutral-300 uppercase tracking-widest">{t('taxonomyDashboard.underDevelopment')}</h3>
                            <p className="text-xs text-neutral-500 mt-1 max-w-xs">{t('taxonomyDashboard.underDevelopmentDesc', { shape: activeShapeTab.toUpperCase() })}</p>
                          </div>
                          <Button variant="outline" size="sm" className="h-8 text-[10px] uppercase font-bold tracking-widest" onClick={() => setActiveShapeTab('polygon')}>
                            {t('taxonomyDashboard.backToPolygon')}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* 🌟 模式 B：Annotation Table */}
        {activeTab === 'annotationTable' && (
          <AnnotationTable
            key={taxonomyViewStateKey}
            annotations={aggregateAnnotations}
            taxonomyClasses={taxonomyClasses}
            taxonomyAttributes={taxonomyAttributes}
            onOpenAnnotation={handleOpenAnnotationFromTable}
            cacheKey={taxonomyViewStateKey}
            viewStateReady={restoredViewStateKey === taxonomyViewStateKey}
            overlapState={annotationTableOverlap}
            onOverlapStateChange={setAnnotationTableOverlap}
            reloadToken={annotationTableReloadToken}
            selectedAnnotationIds={selectedAnnotationIds}
            activeAnnotationId={activeAnnotationId}
            onLoaded={handleAnnotationTableLoaded}
            isAggregating={!secondaryLabelFolderIndex.ready}
          />
        )}

        {/* 🌟 模式 C：Classes 单类专属展示 */}
        {activeTab === 'classes' && activeClass && (
          <div className={`flex-1 flex flex-col overflow-hidden bg-neutral-50 dark:bg-neutral-950 ${isReadOnlySource ? '[&_button]:pointer-events-none [&_input]:pointer-events-none [&_select]:pointer-events-none [&_textarea]:pointer-events-none [&_button]:opacity-50 [&_input]:opacity-60' : ''}`}>
            
            {/* 顶栏：干净内联的编辑工具栏 (已去重合并) */}
            <div className="p-3 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 flex items-center justify-between shrink-0 shadow-sm z-10">
              
              {/* 左侧：颜色修改与名称重命名 */}
              <div className="flex shrink-0 items-center gap-3 rounded-lg border border-neutral-200 bg-white px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-900">
                <div className="relative w-8 h-8 rounded-md shadow-sm border border-neutral-200 overflow-hidden shrink-0 cursor-pointer hover:ring-2 hover:ring-primary/50 transition-all">
                  <input type="color" value={activeClass.color} onChange={e => updateTaxonomyClass(activeClass.id, { color: e.target.value })} className="absolute -top-2 -left-2 w-16 h-16 cursor-pointer" />
                </div>
                
                {/* 🌟 保护 1：禁止修改 background 的名字 */}
                <div className="flex items-center gap-3">

                  {/* --- 第一行：输入框 (左) + 确认重命名胶囊组 (右) --- */}
                  <div className="flex items-center gap-3">
                  <Input 
                    value={renameValue} 
                    onChange={e => setRenameValue(e.target.value)} 
                    onKeyDown={e => { 
                        if (e.key === 'Enter') {
                          e.currentTarget.blur();
                          alert(t('taxonomyDashboard.renameConfirmHint'));
                        } 
                      }}
                    disabled={activeClass.name.toLowerCase() === 'background' || isRenamingClass}
                    style={{
                      width: `${Math.min(256, Math.max(112, renameValue.trim().length * 12 + 24))}px`,
                    }}
                    className={`text-xl font-black border-transparent bg-transparent px-2 h-8 w-auto min-w-[7rem] max-w-64 shadow-none ${
                      activeClass.name.toLowerCase() === 'background' 
                        ? 'opacity-60 cursor-not-allowed' 
                        : 'hover:border-neutral-200 focus:border-blue-500'
                    }`} 
                    placeholder={t('workspace.class') || 'Class Name'}
                  />
                  {/* 当名字发生变化时，在右侧滑出胶囊样式的确认框 */}
                    {renameValue.trim() !== activeClass.name && !isRenamingClass && (
                      <div className="flex items-center gap-1.5 bg-blue-50 dark:bg-blue-950/30 p-1.5 rounded-lg border border-blue-200 shadow-sm animate-in slide-in-from-left-2 shrink-0">
                        <Button
                          size="sm"
                          disabled={isProcessing}
                          className="h-8 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
                          onClick={async () => {
                            const newName = renameValue.trim();
                            if (!newName) return;
                            
                            const oldName = activeClass.name;
                            setIsRenamingClass(true);
                            try {
                              const safeSaveDirs = getSaveDirs();
                              const result = await runTaxonomyWrite(
                                'merge_class',
                                {
                                  save_dirs: safeSaveDirs,
                                  old_names: [oldName],
                                  new_name: newName,
                                },
                                t('taxonomyDashboard.updatingClassLabels', 'Updating class labels'),
                                true,
                              );
                              
                              updateTaxonomyClass(activeClass.id, { name: newName });
                              moveTaxonomyProgressToStatistics();
                              await loadStatistics(true);
                              
                              queueTaxonomyDialog({
                                type: 'success',
                                title: t('taxonomyDashboard.updateComplete', 'Update complete'),
                                description: t('taxonomyDashboard.renameClassSummary', {
                                  old: oldName,
                                  new: newName,
                                  files: Number(result?.modified_files || 0),
                                  objects: Number(result?.modified_objects || 0),
                                }),
                                result: createTaxonomyResult([
                                  { label: t('taxonomyDashboard.oldClassDetail'), value: oldName },
                                  { label: t('taxonomyDashboard.newClassDetail'), value: newName },
                                  { label: t('taxonomyDashboard.changedFilesDetail'), value: String(result?.modified_files || 0) },
                                  { label: t('taxonomyDashboard.changedAnnotationsDetail'), value: String(result?.modified_objects || 0) },
                                ], t('taxonomyDashboard.renameClassOperation')),
                                confirmText: t('common.confirm'),
                                hideCancel: true,
                              });
                            } catch (err: any) {
                              queueTaxonomyDialog({
                                type: 'danger',
                                title: t('taxonomyDashboard.renameFailed', { message: '' }).replace(/:\s*$/, ''),
                                description: err.message,
                                confirmText: t('taxonomyDashboard.ok'),
                                hideCancel: true,
                              });
                              setRenameValue(oldName);
                            } finally {
                              finishTaxonomyWrite();
                              setIsRenamingClass(false);
                            }
                          }}
                        >
                          {isProcessing ? (
                            <><Loader2 className="w-3 h-3 mr-1.5 animate-spin" /> {t('taxonomyDashboard.syncing')}</>
                          ) : (
                            t('taxonomyDashboard.confirmRename')
                          )}
                        </Button>
                        
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={isProcessing || isRenamingClass}
                          className="h-7 w-7 p-0 text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-800"
                          onClick={() => setRenameValue(activeClass.name)} // 取消并恢复原名
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    )}
                  </div>

                  <span className="shrink-0 whitespace-nowrap rounded bg-neutral-100 px-2 py-0.5 font-mono text-[10px] font-bold text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                    {statsData?.classes?.[activeClass.name]?.total_objects || 0} {t('taxonomyDashboard.objects', 'objects')}
                  </span>
                  {activeClass.name.toLowerCase() === 'background' && (
                    <span className="shrink-0 whitespace-nowrap text-[10px] font-bold uppercase tracking-widest text-neutral-400">
                      {t('taxonomyDashboard.systemClassRecycleBin')}
                    </span>
                  )}
                </div>
              </div>
              {/* 右侧：Merge 合并与删除操作 */}
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1.5">
                  <span className="px-1 text-xs font-bold text-neutral-500 dark:text-neutral-400">
                    {t('taxonomyDashboard.mergeInto', 'Merge into')}
                  </span>
                  <Select value={mergeTargetId} onValueChange={setMergeTargetId}>
                    <SelectTrigger className="h-8 w-32 rounded-md border border-neutral-200 bg-white text-xs shadow-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-900">
                      <SelectValue placeholder={t('taxonomyDashboard.none', 'None')}>
                        {mergeTargetId === MERGE_NONE_VALUE
                          ? t('taxonomyDashboard.none', 'None')
                          : taxonomyClasses.find(c => c.id === mergeTargetId)?.name}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={MERGE_NONE_VALUE} className="text-xs">
                        {t('taxonomyDashboard.none', 'None')}
                      </SelectItem>
                      {sortedClasses
                        .filter((c: any) => c.id !== activeClass.id)
                        .map((c: any) => (
                          <SelectItem key={c.id} value={c.id} className="text-xs">
                            {c.name}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  {mergeTargetId && mergeTargetId !== MERGE_NONE_VALUE && (
                    <Button
                      size="sm"
                      className="h-8 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
                      disabled={isProcessing}
                      onClick={requestMergeClass}
                    >
                      {t('taxonomyDashboard.confirmMerge', 'Confirm')}
                    </Button>
                  )}
                  {activeClass && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 rounded-md border-neutral-200 px-3 text-xs font-semibold text-neutral-700 transition-colors hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
                      onClick={() => setShowMergeWithAttr(true)}
                    >
                      {t('taxonomyDashboard.advanced', 'Advanced')}
                    </Button>
                  )}
                </div>

                <div className="h-7 w-px bg-neutral-300 dark:bg-neutral-700" />

                {activeClass.name.toLowerCase() === 'background' ? (
                  <div className="flex items-center">
                    {deleteStage === 0 ? (
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-8 rounded-md px-3 text-xs font-semibold"
                        onClick={() => setDeleteStage(1)}
                      >
                        {t('taxonomyDashboard.clean')}
                      </Button>
                    ) : (
                      <div className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 p-1.5 animate-in slide-in-from-right-2 dark:bg-red-950/30">
                        <Button
                          size="sm"
                          className="h-8 rounded-md bg-red-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-red-700"
                          onClick={executeCleanBackground}
                          disabled={isProcessing}
                        >
                          {isProcessing ? t('taxonomyDashboard.cleaning') : t('taxonomyDashboard.confirmClean')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 w-8 p-0 text-neutral-500 hover:bg-neutral-200"
                          onClick={() => setDeleteStage(0)}
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center">
                    {deleteStage === 0 ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        className="h-8 rounded-md px-3 text-xs font-semibold"
                        onClick={() => setDeleteStage(1)}
                      >
                        {t('taxonomyDashboard.delete')}
                      </Button>
                    ) : (
                      <div className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 p-1.5 animate-in slide-in-from-right-2 dark:bg-red-950/30">
                        <Button
                          size="sm"
                          className={`h-7 px-3 text-[10px] font-black transition-all ${
                            deleteStage === 1
                              ? 'bg-red-500 hover:bg-red-600'
                              : 'bg-red-700 hover:bg-red-800 scale-105 shadow-lg ring-2 ring-red-400 animate-pulse'
                          }`}
                          onClick={() => executeDeleteClass(true)}
                        >
                          {deleteStage === 1 ? t('taxonomyDashboard.hardDelete') : t('taxonomyDashboard.absolutelySure')}
                        </Button>
                        {deleteStage === 1 && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 border-red-200 px-3 text-[10px] font-bold text-red-600"
                            onClick={() => executeDeleteClass(false)}
                          >
                            {t('taxonomyDashboard.softDelete')}
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7 w-7 p-0 text-neutral-500 hover:bg-neutral-200"
                          onClick={() => setDeleteStage(0)}
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* 主体：该类别的专属统计 */}
            <div className="flex-1 overflow-y-auto p-2 custom-scrollbar flex flex-col gap-1.5">
              {statsData?.classes?.[activeClass.name] ? (
                <>
                  {/* --- 上半部分：类的紧凑视图 --- */}
                  <div className="flex flex-col gap-1.5 shrink-0 animate-in fade-in">
                    <div className="order-2 w-full">
                      <TaxonomySectionHeader
                        title={t('taxonomyDashboard.browseSection', 'Browse')}
                        expanded={detailSectionsExpanded.browse}
                        onToggle={() => setDetailSectionsExpanded((previous) => ({ ...previous, browse: !previous.browse }))}
                      />

                      {detailSectionsExpanded.browse && (
                      <div className="w-full flex flex-col pt-1">

                      
                      {/* Scenes Involved + read-only preview */}
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl shadow-sm flex flex-row h-[480px] overflow-hidden">
            <div className="w-[30%] min-w-[220px] max-w-[360px] h-full flex flex-col shrink-0 border-r border-neutral-100 dark:border-neutral-800">
            <div className="flex items-center justify-between border-b border-neutral-100 px-5 py-4 shrink-0 dark:border-neutral-800">
              <h3 className="text-[11px] font-black uppercase tracking-widest text-neutral-600 dark:text-neutral-300">
                {t('taxonomyDashboard.scenesInvolved')}
              </h3>
              <span className="rounded bg-neutral-100 px-2 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-neutral-800">
                {classSceneStems.length || 0} {t('taxonomyDashboard.files')}
              </span>
            </div>
            <div ref={classSceneListRef} className="flex-1 min-h-0 overflow-y-auto p-2 custom-scrollbar">
              <div className="flex flex-col gap-1">
                {classSceneStems.map((stem: string) => {
                  const isSelected = previewStem === stem;
                  const objectCount = previewCounts[stem];
                  return (
                    <div
                      key={stem}
                      data-scene-stem={stem}
                      onClick={() => handlePreviewStemChange(stem)}
                      onDoubleClick={() => handleOpenPreviewScene(stem)}
                      title={t('taxonomyDashboard.tipClickPreview')}
                      className={`group flex items-center justify-between p-2 rounded-lg cursor-pointer transition-all border ${
                        isSelected
                          ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800'
                          : 'border-transparent hover:bg-blue-50 dark:hover:bg-blue-900/20 hover:border-blue-100 dark:hover:border-blue-800'
                      }`}
                    >
                      <div className="flex items-center gap-2 overflow-hidden">
                        <div className={`w-1 h-1 rounded-full bg-blue-400 transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`} />
                        <span className={`text-xs font-medium truncate ${isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-neutral-600 dark:text-neutral-400'}`}>
                          {stem}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-neutral-500">
                          {objectCount ?? '-'}
                        </span>
                        <ArrowRight className="w-3 h-3 text-blue-400 opacity-0 group-hover:opacity-100 -translate-x-2 group-hover:translate-x-0 transition-all" />
                      </div>
                    </div>
                  );
                })}
                
                {classSceneStems.length === 0 && (
                  <div className="py-10 text-center text-neutral-400 text-xs italic">
                    {t('taxonomyDashboard.noScenesFound')}
                  </div>
                )}
              </div>
            </div>

            </div>

            <div className="flex-1 min-h-0 flex flex-col bg-neutral-50/40 dark:bg-neutral-950/30">
              <div className="px-3 py-2 border-b border-neutral-100 dark:border-neutral-800 flex items-center justify-between gap-2 shrink-0">
                <div className="text-[10px] font-black uppercase tracking-widest text-neutral-500">
                  {t('taxonomyDashboard.preview')}
                </div>
                <div className="flex gap-1 overflow-x-auto custom-scrollbar">
                  {views.map((view: any, idx: number) => (
                    <button
                      key={view.id}
                      onClick={() => setPreviewViewId(view.id)}
                      className={`px-2 py-1 rounded text-[9px] font-bold whitespace-nowrap transition-colors ${
                        previewView?.id === view.id
                          ? 'bg-blue-600 text-white'
                          : 'bg-white dark:bg-neutral-900 text-neutral-500 border border-neutral-200 dark:border-neutral-800 hover:text-blue-600'
                      }`}
                    >
                      {view.isMain ? t('view.mainView') : `${t('view.augView')} ${idx}`}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 min-h-0 flex">
                <div className="flex-1 min-w-0 relative bg-neutral-100 dark:bg-neutral-950 flex items-center justify-center">
                  {!previewStem ? (
                    <div className="text-xs text-neutral-400 text-center px-4">{t('taxonomyDashboard.previewSelectScene')}</div>
                  ) : previewLoading ? (
                    <div className="flex items-center gap-2 text-xs text-neutral-400"><Loader2 className="w-4 h-4 animate-spin" /> {t('common.loading')}</div>
                  ) : previewError ? (
                    <div className="text-xs text-red-500 text-center px-4">{previewError}</div>
                  ) : previewImageUrl ? (
                    <>
                      <svg
                        className="absolute inset-0 w-full h-full pointer-events-none transition-all duration-200 ease-out"
                        viewBox={previewViewBox}
                        preserveAspectRatio="xMidYMid meet"
                      >
                        <image
                          href={previewImageUrl}
                          x={0}
                          y={0}
                          width={previewDimensions.width}
                          height={previewDimensions.height}
                          preserveAspectRatio="none"
                        />
                        {previewDisplayObjects.map((obj, index) => (
                          <PreviewOverlayShape
                            key={`${obj.id}-${index}`}
                            obj={obj}
                            index={index}
                            color={activeClass.color || '#3b82f6'}
                            active={previewObjectIndex === index}
                            dimmed={previewObjectIndex !== null && previewObjectIndex !== index}
                          />
                        ))}
                      </svg>
                      {previewDisplayObjects.length === 0 && (
                        <div className="absolute inset-x-3 bottom-3 rounded bg-white/90 dark:bg-neutral-900/90 border border-neutral-200 dark:border-neutral-800 px-3 py-2 text-[10px] text-neutral-500 text-center">
                          {t('taxonomyDashboard.previewNoObjects')}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-xs text-neutral-400 text-center px-4">{t('taxonomyDashboard.previewUnavailable')}</div>
                  )}
                </div>

                <div className="w-16 border-l border-neutral-100 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-1.5 flex flex-col gap-1 overflow-y-auto custom-scrollbar">
                  <button
                    onClick={() => setPreviewObjectIndex(null)}
                    className={`h-7 rounded text-[9px] font-black uppercase transition-colors ${
                      previewObjectIndex === null ? 'bg-blue-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500 hover:text-blue-600'
                    }`}
                  >
                    {t('taxonomyDashboard.previewFull')}
                  </button>
                  {previewObjects.map((obj, index) => (
                    <button
                      key={`${obj.id}-${index}`}
                      onClick={() => setPreviewObjectIndex(index)}
                      onDoubleClick={() => handleOpenPreviewObject(index)}
                      className={`h-7 rounded text-[9px] font-bold transition-colors ${
                        previewObjectIndex === index ? 'bg-blue-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-500 hover:text-blue-600'
                      }`}
                      title={`${index + 1}: ${obj.type}`}
                    >
                      #{index + 1}
                    </button>
                  ))}
                </div>
              </div>

              <div className="px-3 py-1.5 border-t border-neutral-100 dark:border-neutral-800 text-[9px] text-neutral-400 font-mono truncate shrink-0">
                {previewStem ? `${previewStem} | ${activeClass.name} | ${previewObjects.length} ${t('taxonomyDashboard.objects')}` : t('taxonomyDashboard.tipClickPreview')}
              </div>
            </div>
          </div>
        </div>

                      )}
                    </div>

                    <div className="order-1 w-full">
                      <TaxonomySectionHeader
                        title={t('taxonomyDashboard.statisticsSection', 'Statistics')}
                        expanded={detailSectionsExpanded.statistics}
                        onToggle={() => setDetailSectionsExpanded((previous) => ({ ...previous, statistics: !previous.statistics }))}
                      />

                      {/* 右侧：内容展示区 */}
                      {detailSectionsExpanded.statistics && (
                      <div className="w-full pt-1">
                      <div className="w-full overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
                      <div className="flex min-h-[420px] overflow-hidden">
                        <div className="w-44 shrink-0 border-r border-neutral-200 bg-neutral-50/50 p-3 dark:border-neutral-800 dark:bg-neutral-950/20">
                          <h4 className="mb-3 px-2 text-sm font-black uppercase tracking-wider text-neutral-800 dark:text-neutral-100">
                            {t('taxonomyDashboard.geometryFilter')}
                          </h4>
                          <div className="flex flex-col gap-1">
                            {['bbox', 'polygon'].map((shapeId) => {
                              const isActive = activeClassShapeTab === shapeId;
                              const shapeCount = statsData?.classes?.[activeClass.name]?.shapes?.[shapeId]?.total_objects || 0;
                              const shapeLabel = shapeId === 'bbox'
                                ? t('taxonomyDashboard.boundingBox')
                                : t('taxonomyDashboard.polygon');

                              return (
                                <button
                                  key={shapeId}
                                  type="button"
                                  onClick={() => setActiveClassShapeTab(shapeId)}
                                  className={`group flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-xs font-bold transition-all ${
                                    isActive
                                      ? 'bg-white text-blue-600 shadow-sm ring-1 ring-neutral-200 dark:bg-neutral-800 dark:text-blue-400 dark:ring-neutral-700'
                                      : 'text-neutral-500 hover:bg-neutral-200/50 dark:text-neutral-400 dark:hover:bg-neutral-800/50'
                                  }`}
                                >
                                  <span className="flex items-center gap-2">
                                    {shapeLabel}
                                  </span>
                                  <span className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${
                                    isActive
                                      ? 'bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400'
                                      : 'bg-neutral-100 text-neutral-400 dark:bg-neutral-900'
                                  }`}>
                                    {shapeCount}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="min-w-0 flex-1 overflow-y-auto p-4 custom-scrollbar">
                      {['bbox', 'polygon'].includes(activeClassShapeTab) ? (
                        statsData.classes[activeClass.name].shapes && statsData.classes[activeClass.name].shapes[activeClassShapeTab] ? (
                          
                          <div className="flex flex-col w-full gap-3">
                            
                            {/* 上半部分：4个基础图形图表 (维持 2 列网格) */}
                            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 animate-in fade-in slide-in-from-right-4">
                              <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden">
                                <AxisBarChart 
                                  title={`${t('taxonomyDashboard.boxesPerImage')} (${activeClassShapeTab.toUpperCase()})`}
                                  xLabel={t('taxonomyDashboard.objectsCount')} yLabel={t('taxonomyDashboard.images')}
                                  colorClass="bg-purple-500/60"
                                  data={statsData.classes[activeClass.name].shapes[activeClassShapeTab].box_number_distribution} 
                                />
                              </div>
                              <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden">
                                <AxisBarChart 
                                  title={`${t('taxonomyDashboard.areaDistribution')} (${activeClassShapeTab.toUpperCase()})`}
                                  xLabel={t('taxonomyDashboard.relativeArea')} yLabel={t('taxonomyDashboard.objects')}
                                  colorClass="bg-blue-500/60"
                                  data={statsData.classes[activeClass.name].shapes[activeClassShapeTab].area_distribution} 
                                />
                              </div>
                              <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden">
                                <AxisBarChart 
                                  title={`${t('taxonomyDashboard.shapeRate')} (${activeClassShapeTab.toUpperCase()})`}
                                  xLabel={t('taxonomyDashboard.aspectRatio')} yLabel={t('taxonomyDashboard.objects')}
                                  colorClass="bg-teal-500/60"
                                  data={statsData.classes[activeClass.name].shapes[activeClassShapeTab].shape_rate_distribution} 
                                />
                              </div>
                              <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-xl p-5 shadow-sm min-w-0 overflow-hidden flex justify-center">
                                <JointPlotHeatmap 
                                  title={`${t('taxonomyDashboard.spatialJointDist')} (${activeClassShapeTab.toUpperCase()})`}
                                  matrix={statsData.classes[activeClass.name].shapes[activeClassShapeTab].heatmap_center?.flat().reduce((rows:any, key:any, index:number) => (index % 10 == 0 ? rows.push([key]) : rows[rows.length-1].push(key)) && rows, [])} 
                                />
                              </div>
                            </div>

                            {/* 🌟 下半部分：属性统计大盘 (脱离网格，独占 100% 宽度) */}
                            {statsData.classes[activeClass.name].shapes[activeClassShapeTab].attribute_details && 
                             Object.keys(statsData.classes[activeClass.name].shapes[activeClassShapeTab].attribute_details).length > 0 && (
                              <div className="animate-in fade-in slide-in-from-bottom-4">
                                {/* 完美复用刚刚抽离出来的 Wrapper 卡片 */}
                                <AttributeAnalysisCard 
                                  title={`${activeClass.name} - ${activeClassShapeTab} ${t('taxonomy.attributes')}`}
                                  icon={activeClass.color}
                                  variant="class"
                                  totalTags={Object.values(statsData.classes[activeClass.name].shapes[activeClassShapeTab].attribute_counts || {}).reduce((a:any, b:any) => a + b, 0)}
                                  densityData={statsData.classes[activeClass.name].shapes[activeClassShapeTab].attribute_counts}
                                  detailsData={statsData.classes[activeClass.name].shapes[activeClassShapeTab].attribute_details}
                                />
                              </div>
                            )}
                            
                          </div>

                        ) : (
                          <div className="h-full flex flex-col items-center justify-center text-neutral-400 opacity-50">
                            <Activity className="w-12 h-12 mb-4 opacity-50" />
                            <p>{t('taxonomyDashboard.noDataForTitle', { title: `${activeClassShapeTab} ${activeClass.name}` })}</p>
                          </div>
                        )
                      ) : (
                        <div className="h-full flex flex-col items-center justify-center space-y-4 animate-in fade-in zoom-in-95">
                          <div className="w-20 h-20 rounded-full bg-neutral-50 dark:bg-neutral-800 flex items-center justify-center border border-dashed border-neutral-200 dark:border-neutral-700">
                             <Settings className="w-10 h-10 text-neutral-300 dark:text-neutral-600 animate-spin-slow" />
                          </div>
                          <div className="text-center">
                            <h3 className="text-lg font-black text-neutral-700 dark:text-neutral-300 uppercase tracking-widest">Under Development</h3>
                            <p className="text-xs text-neutral-500 mt-1 max-w-xs">Detailed statistical analysis for <span className="font-bold text-blue-500">{activeClassShapeTab.toUpperCase()}</span> is not yet implemented.</p>
                          </div>
                          <Button variant="outline" size="sm" className="h-8 text-[10px] uppercase font-bold tracking-widest" onClick={() => setActiveClassShapeTab('polygon')}>
                            {t('taxonomyDashboard.backToPolygon')}
                          </Button>
                        </div>
                      )}
                        </div>
                      </div>
                    </div>
                    </div>
                    )}

                    </div>
                  </div>
                </>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-neutral-400">
                  <Activity className="w-12 h-12 mb-4 opacity-20" />
                  <p>{t('workspace.noSpecificStats', 'No specific statistics found for "{{name}}".', { name: activeClass.name })}</p>
                  <p className="text-xs mt-2">{t('workspace.tryRefreshStats', 'Try adding some boxes or click "Refresh Statistics" in Overview.')}</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 🌟 模式 C：Attributes 详情与统计看板 */}
        {activeTab === 'attributes' && activeAttribute && (
          <div className={`flex-1 flex flex-col overflow-hidden bg-neutral-50 dark:bg-neutral-950 ${isReadOnlySource ? '[&_button]:pointer-events-none [&_input]:pointer-events-none [&_select]:pointer-events-none [&_textarea]:pointer-events-none [&_button]:opacity-50 [&_input]:opacity-60' : ''}`}>
            
            {/* 1. 紧凑标题：名称仍可直接编辑，属性值管理放入独立窗口 */}
            <div className="p-3 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 shrink-0 shadow-sm z-10">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3 rounded-lg border border-neutral-200 bg-white px-2 py-1.5 shadow-sm dark:border-neutral-700 dark:bg-neutral-900">
                  <span
                    className="h-8 w-8 shrink-0 rounded-full border border-black/10 shadow-sm"
                    style={{
                      backgroundColor: ATTRIBUTE_COLUMN_PALETTE[
                        Math.max(0, sortedAttributes.findIndex((attribute: any) => attribute.id === activeAttribute.id))
                        % ATTRIBUTE_COLUMN_PALETTE.length
                      ],
                    }}
                  />
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Input
                      value={attributeRenameValue}
                      onChange={(event) => setAttributeRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void executeRenameAttribute();
                      }}
                      disabled={isRenamingAttribute}
                      style={{
                        width: `${Math.min(256, Math.max(112, attributeRenameValue.trim().length * 12 + 24))}px`,
                      }}
                      className="h-8 w-auto min-w-[7rem] max-w-64 border-transparent bg-transparent px-2 text-sm font-black shadow-none hover:border-neutral-200 focus:border-blue-500"
                      placeholder={t('workspace.attributeName', 'Attribute name')}
                    />
                    {attributeRenameValue.trim() !== activeAttribute.name && !isRenamingAttribute && (
                      <div className="flex shrink-0 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 p-1.5 shadow-sm dark:border-blue-900/50 dark:bg-blue-950/30">
                        <Button
                          type="button"
                          size="sm"
                          disabled={isProcessing || isRenamingAttribute}
                          className="h-8 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-blue-700"
                          onClick={() => void executeRenameAttribute()}
                        >
                          {isProcessing && <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />}
                          {t('taxonomyDashboard.confirmRename', 'Rename')}
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={isProcessing}
                          className="h-7 w-7 p-0 text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-800"
                          onClick={() => setAttributeRenameValue(activeAttribute.name)}
                          title={t('common.cancel')}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <span className="shrink-0 whitespace-nowrap rounded bg-neutral-100 px-2 py-0.5 font-mono text-[10px] font-bold text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                    {attributeValueOptions.reduce((sum, option) => sum + option.objectCount, 0)} {t('taxonomyDashboard.objects', 'objects')}
                  </span>
                </div>
                <div className="flex min-w-0 flex-1 items-center justify-end gap-3">
                  <span className="px-1 text-xs font-bold text-neutral-500 dark:text-neutral-400">
                    {t('taxonomyDashboard.attributeValueLabel', 'Attribute value')}:
                  </span>
                  <Select
                    value={attributeSelectValue || undefined}
                    onValueChange={handleAttributeValueChange}
                  >
                    <SelectTrigger
                      aria-label={t('taxonomyDashboard.valueList', 'Value list')}
                      className="h-8 w-32 rounded-md border border-neutral-200 bg-white text-xs shadow-none focus:ring-1 focus:ring-blue-500 dark:border-neutral-700 dark:bg-neutral-900"
                    >
                      <SelectValue placeholder={t('taxonomyDashboard.valueList', 'Value list')} />
                    </SelectTrigger>
                    <SelectContent>
                      {attributeValueOptions.map((option) => (
                        <SelectItem key={`attribute-header-value-${option.value}`} value={option.value} className="text-xs">
                          {option.value}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 rounded-md border-neutral-200 px-3 text-xs font-semibold dark:border-neutral-700"
                    onClick={() => setShowAttributeValueManager(true)}
                  >
                    {t('taxonomyDashboard.manageAttributeValues', 'Settings')}
                  </Button>
                  <div className="h-7 w-px bg-neutral-300 dark:bg-neutral-700" />
                  {showAttrDeleteConfirm ? (
                    <div className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 p-1.5 dark:border-red-900/50 dark:bg-red-950/30">
                      <span className="px-2 text-[10px] font-bold uppercase tracking-wider text-red-600">
                        {t('workspace.deleteFromAllFiles', 'Delete from all files?')}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 rounded-md bg-red-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-red-700"
                        onClick={executeDeleteAttribute}
                        disabled={isProcessing}
                      >
                        {t('common.confirm')}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 p-0 text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-800"
                        onClick={() => setShowAttrDeleteConfirm(false)}
                        disabled={isProcessing}
                        title={t('common.cancel')}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="h-8 rounded-md px-3 text-xs font-semibold"
                      onClick={() => setShowAttrDeleteConfirm(true)}
                    >
                      {t('taxonomyDashboard.delete', 'Delete')}
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {showAttributeValueManager && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
                onMouseDown={(event) => {
                  if (event.target === event.currentTarget) closeAttributeValueManager();
                }}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label={t('taxonomyDashboard.attributeValueManager', 'Attribute value manager')}
                  className="flex max-h-[86vh] w-[820px] max-w-full flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <div className="flex shrink-0 items-center justify-between border-b border-neutral-200 px-5 py-3 dark:border-neutral-800">
                    <div className="flex min-w-0 items-center">
                      <h2 className="truncate text-sm font-bold text-neutral-900 dark:text-neutral-100">
                        {t('taxonomyDashboard.attributeValueManager', 'Attribute value manager')}
                      </h2>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0 text-neutral-500"
                      onClick={closeAttributeValueManager}
                      title={t('common.cancel')}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
                    {(() => {
                      const savedOptions = Array.isArray(activeAttribute.options) ? activeAttribute.options : [];
                      const savedDefault = activeAttribute.defaultValue || '';
                      const currentOptions = attrDraft?.options ?? savedOptions;
                      const currentDefault = attrDraft?.defaultValue ?? (activeAttribute.defaultValue || '');
                      const sourceOptions = Array.from(new Set(
                        [...savedOptions, ...currentOptions]
                          .map((option) => String(option))
                          .filter((option) => option.trim()),
                      ));
                      const attributeDetails = statsData?.global?.attribute_details?.[activeAttribute.name] || {};
                      const attributeStatisticsReady = statsStatus === 'done'
                        && Boolean(statsData?.global)
                        && Object.prototype.hasOwnProperty.call(statsData?.global || {}, 'attribute_details');
                      const getAttributeValueUsageCount = (value: string) => {
                        if (!attributeStatisticsReady) return null;
                        const normalizedValue = String(value || '').trim();
                        return Object.entries(attributeDetails).reduce((total, [storedValue, count]) => {
                          const normalizedStoredValue = String(storedValue).trim();
                          const mappedTarget = attributeValueMerges[normalizedStoredValue] || normalizedStoredValue;
                          return mappedTarget === normalizedValue ? total + Number(count || 0) : total;
                        }, 0);
                      };
                      const candidateMergeEntries = Object.entries(attributeValueMerges).filter(([source, target]) => (
                        source !== target
                        && sourceOptions.some((option) => option.trim() === source)
                        && currentOptions.some((option) => option.trim() === target)
                      ));
                      const mappedSourceSet = new Set(candidateMergeEntries.map(([source]) => source));
                      const mergeTargetOptions = currentOptions.filter((option) => !mappedSourceSet.has(option.trim()));
                      const mappedEntries = candidateMergeEntries.filter(([, target]) => (
                        mergeTargetOptions.some((option) => option.trim() === target)
                      ));
                      const valueSettingsDirty = attributeValueSettingsDirty;
                      const mergeSettingsDirty = mappedEntries.length > 0;

                      const renderAddButton = () => (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 border-purple-200 px-2 text-[10px] font-bold text-purple-700 hover:bg-purple-50 dark:border-purple-800 dark:text-purple-300 dark:hover:bg-purple-900/30"
                          onClick={() => {
                            const nextOptions = [...currentOptions, `new_option_${currentOptions.length + 1}`];
                            setAttrDraft({ options: nextOptions, defaultValue: currentDefault || nextOptions[0] });
                          }}
                        >
                          <Plus className="mr-1 h-3 w-3" /> {t('common.add')}
                        </Button>
                      );

                      const readDroppedSources = (event: React.DragEvent) => {
                        const raw = event.dataTransfer.getData('application/x-multianno-attribute-values')
                          || event.dataTransfer.getData('application/x-multianno-attribute-value')
                          || event.dataTransfer.getData('text/plain');
                        if (!raw) return [];
                        try {
                          const parsed = JSON.parse(raw);
                          if (Array.isArray(parsed)) {
                            return Array.from(new Set(parsed
                              .filter((value): value is string => typeof value === 'string')
                              .map((value) => value.trim())
                              .filter(Boolean)));
                          }
                        } catch {
                          // A single source value is stored as plain text.
                        }
                        return [String(raw).trim()].filter(Boolean);
                      };

                      return (
                        <div className="grid gap-4">
                          <section className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
                            <div className="flex min-h-7 items-center justify-between gap-2">
                              <h3 className="text-xs font-semibold text-neutral-800 dark:text-neutral-100">
                                {t('taxonomyDashboard.attributeValueNameSettings', '1. Default value and value name settings')}
                              </h3>
                            </div>
                            <div className="mt-3 flex flex-wrap items-center gap-1.5">
                              {currentOptions.length === 0 && (
                                <span className="text-[10px] italic text-neutral-400">
                                  {t('workspace.noOptionsDefined', 'No options defined.')}
                                </span>
                              )}
                              {currentOptions.map((opt: string, index: number) => (
                                <div
                                  key={`attribute-option-${index}`}
                                  className={`inline-flex min-w-0 items-center gap-0.5 rounded-md border px-1 py-0 transition-colors ${
                                    valueSettingsDirty
                                      ? 'border-purple-200 bg-purple-50/50 dark:border-purple-800 dark:bg-purple-900/10'
                                      : 'border-neutral-200 bg-neutral-50/70 dark:border-neutral-800 dark:bg-neutral-950'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    title={currentDefault === opt ? t('workspace.default', 'Default') : t('workspace.setDefault', 'Set Default')}
                                    onClick={() => setAttrDraft({ options: currentOptions, defaultValue: opt })}
                                    className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                                      currentDefault === opt
                                        ? 'border-purple-500 bg-purple-500 text-white'
                                        : 'border-neutral-300 bg-white hover:border-purple-400 dark:border-neutral-600 dark:bg-neutral-800'
                                    }`}
                                  >
                                    {currentDefault === opt && <Check className="h-2 w-2" />}
                                  </button>
                                  <Input
                                    value={opt}
                                    onChange={e => handleAttributeOptionChange(index, e.target.value, currentOptions, currentDefault)}
                                    className={`h-6 w-24 bg-transparent px-1 text-[10px] font-bold shadow-none focus:border-purple-400 focus:ring-0 ${currentDefault === opt ? 'text-purple-700 dark:text-purple-300' : ''}`}
                                  />
                                  {(() => {
                                    const usageCount = getAttributeValueUsageCount(opt);
                                    const canDelete = usageCount === 0;
                                    const deleteTitle = usageCount === null
                                      ? t('taxonomyDashboard.attributeValueDeleteStatisticsPending', 'Load statistics before deleting this value.')
                                      : canDelete
                                        ? t('taxonomyDashboard.deleteValue', 'Delete value')
                                        : t('taxonomyDashboard.attributeValueDeleteDisabled', {
                                          count: usageCount,
                                          defaultValue: 'This value is used by {{count}} objects. Use value merge instead.',
                                        });
                                    return (
                                      <span className="inline-flex" title={deleteTitle}>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon"
                                          disabled={isProcessing || !canDelete}
                                          aria-label={deleteTitle}
                                          className="h-5 w-5 shrink-0 text-neutral-400 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-35 dark:hover:bg-red-950/30"
                                          onClick={() => deleteAttributeValue(opt, sourceOptions, currentOptions, currentDefault)}
                                        >
                                          <Trash2 className="h-3 w-3" />
                                        </Button>
                                      </span>
                                    );
                                  })()}
                                </div>
                              ))}
                            </div>
                            <div className="mt-3 flex items-center justify-between gap-2 border-t border-neutral-100 pt-3 dark:border-neutral-800">
                              {renderAddButton()}
                              {valueSettingsDirty && (
                                <div className="flex shrink-0 items-center gap-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={isProcessing}
                                    className="h-7 bg-blue-600 px-3 text-[10px] font-bold text-white hover:bg-blue-700"
                                    onClick={() => void executeApplyAttribute('values')}
                                  >
                                    {isProcessing && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                                    {t('workspace.syncToFiles', 'Confirm')}
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={isProcessing}
                                    className="h-7 px-2 text-[10px] font-medium text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-800"
                                    onClick={() => {
                                      setAttrDraft(null);
                                      setAttributeValueMergeSource(null);
                                      setAttributeValueMergeSelectedSources(new Set());
                                      setAttributeValueSelectionRect(null);
                                    }}
                                  >
                                    {t('common.cancel')}
                                  </Button>
                                </div>
                              )}
                            </div>
                          </section>

                          <section className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
                            <div className="flex items-center justify-between gap-2">
                              <h3 className="text-xs font-semibold text-neutral-800 dark:text-neutral-100">
                                {t('taxonomyDashboard.attributeValueMerge', '2. Merge attribute values')}
                              </h3>
                              <span className={`text-[10px] font-medium ${mappedEntries.length > 0 ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-400'}`}>
                                {mappedEntries.length} {t('taxonomyDashboard.mapped', 'mapped')}
                              </span>
                            </div>
                            <div ref={attributeValueMappingGridRef} className="relative mt-3 grid min-h-[180px] grid-cols-2 gap-3">
                              <svg className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible" aria-hidden="true">
                                {attributeValueConnectionLines.map((line) => {
                                  const curveOffset = Math.max(28, (line.x2 - line.x1) / 2);
                                  const path = `M ${line.x1} ${line.y1} C ${line.x1 + curveOffset} ${line.y1}, ${line.x2 - curveOffset} ${line.y2}, ${line.x2} ${line.y2}`;
                                  return (
                                    <g
                                      key={`${line.sourceId}-${line.targetId}`}
                                      className="pointer-events-auto cursor-pointer"
                                      role="button"
                                      aria-label={t('workspace.removeMapping', 'Click to remove mapping')}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        unmapAttributeValue(line.sourceId);
                                      }}
                                    >
                                      <title>{t('workspace.removeMapping', 'Click to remove mapping')}</title>
                                      <path d={path} fill="none" stroke="transparent" strokeWidth="12" />
                                      <path d={path} fill="none" stroke={line.color} strokeWidth="2.5" strokeLinecap="round" />
                                      <circle cx={line.x2} cy={line.y2} r="3.5" fill={line.color} />
                                    </g>
                                  );
                                })}
                              </svg>
                              <div className="min-w-0">
                                <p className="mb-1.5 text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                                  {t('taxonomyDashboard.sourceAttributeValues', 'Source values')}
                                </p>
                                <div
                                  ref={attributeValueSourceListRef}
                                  className="relative z-20 max-h-64 select-none space-y-1 overflow-y-auto rounded-md border border-neutral-200 p-1.5 dark:border-neutral-700"
                                  onPointerDown={startAttributeValueSourceSelection}
                                  onPointerMove={updateAttributeValueSourceSelection}
                                  onPointerUp={finishAttributeValueSourceSelection}
                                  onPointerCancel={finishAttributeValueSourceSelection}
                                  onScroll={recalculateAttributeValueConnectionLines}
                                >
                                  {sourceOptions.map((source, index) => {
                                    const target = attributeValueMerges[source.trim()];
                                    const sourceId = source.trim();
                                    const isSelected = attributeValueMergeSelectedSources.has(sourceId)
                                      || attributeValueMergeSource === sourceId;
                                    return (
                                      <div
                                        key={`attribute-merge-source-${source}`}
                                        ref={(element) => { attributeValueSourceRefs.current[source.trim()] = element; }}
                                        onClick={(event) => {
                                          if (attributeValueSuppressNextSourceClickRef.current) {
                                            attributeValueSuppressNextSourceClickRef.current = false;
                                            return;
                                          }
                                          if (event.ctrlKey || event.metaKey) {
                                            const next = new Set(attributeValueMergeSelectedSources);
                                            if (next.has(sourceId)) next.delete(sourceId);
                                            else next.add(sourceId);
                                            setAttributeValueMergeSelectedSources(next);
                                            setAttributeValueMergeSource(Array.from(next)[0] || null);
                                          } else {
                                            setAttributeValueMergeSelectedSources(new Set([sourceId]));
                                            setAttributeValueMergeSource(sourceId);
                                          }
                                        }}
                                        className={`flex min-w-0 items-center gap-1.5 rounded-md border px-1.5 py-1.5 text-[11px] transition-colors ${
                                          isSelected
                                            ? 'border-blue-500 bg-blue-50 ring-1 ring-blue-300 dark:border-blue-500 dark:bg-blue-950/40 dark:ring-blue-700'
                                            : target
                                              ? 'border-blue-200 bg-blue-50/60 dark:border-blue-800 dark:bg-blue-950/30'
                                              : 'border-transparent hover:border-neutral-200 hover:bg-neutral-50 dark:hover:border-neutral-700 dark:hover:bg-neutral-800'
                                        }`}
                                      >
                                        <span
                                          draggable
                                          data-attribute-value-drag-handle="true"
                                          title={t('taxonomyDashboard.dragValueToTarget', 'Drag to a target value')}
                                          onDragStart={(event) => {
                                            const selectedSources = attributeValueMergeSelectedSources.has(sourceId)
                                              ? Array.from(attributeValueMergeSelectedSources)
                                              : [sourceId];
                                            event.dataTransfer.setData('application/x-multianno-attribute-values', JSON.stringify(selectedSources));
                                            event.dataTransfer.setData('application/x-multianno-attribute-value', sourceId);
                                            event.dataTransfer.setData('text/plain', sourceId);
                                            event.dataTransfer.effectAllowed = 'move';
                                            setAttributeValueMergeSelectedSources(new Set(selectedSources));
                                            setAttributeValueMergeSource(sourceId);
                                          }}
                                          className="flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-neutral-400 active:cursor-grabbing dark:text-neutral-500"
                                        >
                                          <GripVertical className="h-3.5 w-3.5" />
                                        </span>
                                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: TAXONOMY_COLORS[index % TAXONOMY_COLORS.length] }} />
                                        <span className="min-w-0 flex-1 truncate font-medium">{source}</span>
                                      </div>
                                    );
                                  })}
                                  {attributeValueSelectionRect && (
                                    <div
                                      className="pointer-events-none absolute z-30 rounded border border-blue-500 bg-blue-500/10"
                                      style={{
                                        left: attributeValueSelectionRect.left,
                                        top: attributeValueSelectionRect.top,
                                        width: attributeValueSelectionRect.width,
                                        height: attributeValueSelectionRect.height,
                                      }}
                                    />
                                  )}
                                </div>
                              </div>

                              <div className="min-w-0">
                                <p className="mb-1.5 text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                                  {t('taxonomyDashboard.targetAttributeValues', 'Target values')}
                                </p>
                                <div className="relative z-20 max-h-64 space-y-1 overflow-y-auto rounded-md border border-neutral-200 p-1.5 dark:border-neutral-700" onScroll={recalculateAttributeValueConnectionLines}>
                                  {mergeTargetOptions.length === 0 && (
                                    <p className="p-4 text-center text-[10px] text-neutral-400">
                                      {t('workspace.noOptionsDefined', 'No options defined.')}
                                    </p>
                                  )}
                                  {mergeTargetOptions.map((target, index) => {
                                    const normalizedTarget = target.trim();
                                    const mappedSources = mappedEntries
                                      .filter(([, mappedTarget]) => mappedTarget === normalizedTarget)
                                      .map(([source]) => source);
                                    return (
                                      <div
                                        key={`attribute-merge-target-${target}`}
                                        ref={(element) => { attributeValueTargetRefs.current[target.trim()] = element; }}
                                        onDragOver={(event) => event.preventDefault()}
                                        onDrop={(event) => {
                                          event.preventDefault();
                                          const droppedSources = readDroppedSources(event);
                                          if (droppedSources.length > 0) mapAttributeValues(droppedSources, normalizedTarget, mergeTargetOptions);
                                        }}
                                        onClick={() => {
                                          const selectedSources = attributeValueMergeSelectedSources.size > 0
                                            ? Array.from(attributeValueMergeSelectedSources)
                                            : attributeValueMergeSource
                                              ? [attributeValueMergeSource]
                                              : [];
                                          if (selectedSources.length > 0) mapAttributeValues(selectedSources, normalizedTarget, mergeTargetOptions);
                                        }}
                                        className="rounded-md border border-neutral-200 bg-neutral-50 p-1.5 transition-colors hover:border-blue-300 hover:bg-blue-50/50 dark:border-neutral-700 dark:bg-neutral-800/60 dark:hover:border-blue-700 dark:hover:bg-blue-950/20"
                                      >
                                        <div className="flex items-center gap-1.5">
                                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: TAXONOMY_COLORS[index % TAXONOMY_COLORS.length] }} />
                                          <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">{target}</span>
                                          <span className="text-[10px] text-neutral-400">{mappedSources.length}</span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </div>
                            {mergeSettingsDirty && (
                              <div className="mt-3 flex justify-end gap-1 border-t border-neutral-100 pt-3 dark:border-neutral-800">
                                <span
                                  className="inline-flex"
                                  title={valueSettingsDirty
                                    ? t('taxonomyDashboard.attributeValueMergeConfirmPendingSettings', 'Confirm value settings first.')
                                    : undefined}
                                >
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={isProcessing || valueSettingsDirty}
                                    className="h-7 bg-blue-600 px-3 text-[10px] font-bold text-white hover:bg-blue-700"
                                    onClick={() => void executeApplyAttribute('merges')}
                                  >
                                    {isProcessing && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                                    {t('workspace.syncToFiles', 'Confirm')}
                                  </Button>
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={isProcessing}
                                  className="h-7 px-2 text-[10px] font-medium text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-800"
                                  onClick={() => {
                                    setAttributeValueMerges({});
                                    setAttributeValueMergeSource(null);
                                    setAttributeValueMergeSelectedSources(new Set());
                                    setAttributeValueSelectionRect(null);
                                  }}
                                >
                                  {t('common.cancel')}
                                </Button>
                              </div>
                            )}
                          </section>
                        </div>
                      );
                    })()}
                  </div>

                  <div className="flex shrink-0 justify-end border-t border-neutral-200 px-5 py-3 dark:border-neutral-800">
                    <Button type="button" variant="outline" className="h-9 px-4 text-sm" onClick={closeAttributeValueManager}>
                      {t('common.cancel')}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* 2. 主体区 */}
            <div className="flex-1 overflow-y-auto p-2 custom-scrollbar flex flex-col gap-1.5">
              <div className="flex flex-col gap-1.5 items-stretch animate-in fade-in">
                <div className="order-2 w-full">
                  <TaxonomySectionHeader
                    title={t('taxonomyDashboard.browseSection', 'Browse')}
                    expanded={detailSectionsExpanded.browse}
                    onToggle={() => setDetailSectionsExpanded((previous) => ({ ...previous, browse: !previous.browse }))}
                  />

                  {detailSectionsExpanded.browse && (
                  <div className="w-full min-w-0 shrink-0 pt-1">
                  <ScenePreviewPanel
                    sceneStems={attributeSceneStems}
                    sceneSelectionKey={previewFilterKey}
                    previewCounts={previewCounts}
                    previewStem={previewStem}
                    onPreviewStemChange={handlePreviewStemChange}
                    onOpenScene={handleOpenPreviewScene}
                    views={views}
                    previewView={previewView}
                    onPreviewViewChange={setPreviewViewId}
                    previewLoading={previewLoading}
                    previewError={previewError}
                    previewImageUrl={previewImageUrl}
                    previewDimensions={previewDimensions}
                    previewDisplayObjects={previewDisplayObjects}
                    previewViewBox={previewViewBox}
                    previewObjectIndex={previewObjectIndex}
                    onPreviewObjectChange={setPreviewObjectIndex}
                    onOpenPreviewObject={handleOpenPreviewObject}
                    color={previewColor}
                  />
                </div>
                  )}
                </div>

                <div className="order-1 w-full">
                  <TaxonomySectionHeader
                    title={t('taxonomyDashboard.statisticsSection', 'Statistics')}
                    expanded={detailSectionsExpanded.statistics}
                    onToggle={() => setDetailSectionsExpanded((previous) => ({ ...previous, statistics: !previous.statistics }))}
                  />

                  {detailSectionsExpanded.statistics && (
                  <div className="w-full pt-1">
                  <div className="w-full min-w-0 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
                  <div className="mb-3 flex items-center justify-between gap-3 border-b border-neutral-100 pb-2 dark:border-neutral-800">
                    <div className="flex min-w-0 items-center gap-2">
                      <h3 className="text-[11px] font-black uppercase tracking-widest text-neutral-600 dark:text-neutral-300">
                        {t('taxonomyDashboard.attributeValuesDistribution', 'Attribute Values Distribution')}
                      </h3>
                    </div>
                    <span className="shrink-0 rounded bg-neutral-100 px-2 py-0.5 font-mono text-[10px] text-neutral-500 dark:bg-neutral-800">
                      {attributeValueOptions.length}
                    </span>
                  </div>

                  <DistributionPanel
                    rows={attributeValueDistributionRows}
                    columns={[
                      { key: 'label', label: t('taxonomyDashboard.valueFilter', 'Value') },
                      { key: 'secondary', label: t('taxonomyDashboard.scenesCount', 'Scenes') },
                      { key: 'count', label: t('taxonomyDashboard.objects', 'Objects') },
                      { key: 'share', label: t('taxonomyDashboard.share', 'Share') },
                    ]}
                    series={attributeValueDistributionSeries}
                    onRowClick={(row) => handleAttributeValueChange(row.label)}
                    selectedRowLabel={selectedAttributeValueKey}
                  />
                </div>
                </div>
                )}
                </div>
              </div>

            </div>
          </div>
        )}
      </div>

      {/* ================= 3. 底部持久状态栏 ================= */}
      <div className="p-3 border-t border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 flex items-center gap-3 shrink-0 z-20 shadow-[0_-4px_10px_rgba(0,0,0,0.02)]">
        <div
          className="min-w-0 flex-1 h-9 flex items-center overflow-hidden"
          role="status"
          aria-live="polite"
        >
          {activeTab === 'annotationTable' && !secondaryLabelFolderIndex.ready && labelIndexProgress.total > 0 ? (
            <OperationProgress
              stageIndex={1}
              stageCount={1}
              stageName={t('taxonomyDashboard.preparingAnnotationTable', 'Preparing annotation table')}
              current={labelIndexProgress.current}
              total={labelIndexProgress.total}
              operationKey="annotation-index-load"
            />
          ) : annotationTableLoading ? (
            <OperationProgress
              stageIndex={1}
              stageCount={1}
              stageName={t('taxonomyDashboard.preparingAnnotationTable', 'Preparing annotation table')}
              current={0}
              total={0}
              operationKey="annotation-table-load"
            />
          ) : processingProgress && (
            <OperationProgress
              stageIndex={processingProgress.stageIndex}
              stageCount={processingProgress.stageCount}
              stageName={processingProgress.stageName}
              current={processingProgress.current}
              total={processingProgress.total}
              operationKey={processingProgress.operationKey}
            />
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="outline"
            disabled={statsStatus === 'loading' || isProcessing}
            onClick={handleReload}
            className="h-9 rounded-md px-4 text-sm font-semibold"
          >
            {t('taxonomyDashboard.reload', 'Reload')}
          </Button>
          <Button disabled={isProcessing} onClick={(e) => { e.preventDefault(); if (onClose) onClose(); }} className="h-9 rounded-md bg-blue-600 px-6 text-sm font-semibold text-white transition-colors hover:bg-blue-700">
            {t('common.confirm', 'Confirm & Close')}
          </Button>
        </div>
      </div>
    
    {/* Advanced class merge: create targets, map sources, then configure origin attributes. */}
    {showMergeWithAttr && activeClass && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
        <div className="flex max-h-[88vh] w-[760px] max-w-full flex-col rounded-xl border border-neutral-200 bg-white p-5 shadow-xl dark:border-neutral-700 dark:bg-neutral-900">
          <div className="mb-4 shrink-0 border-b border-neutral-200 pb-3 dark:border-neutral-800">
            <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
              {t('workspace.mergeClassesKeepAttributes', 'Merge class & keep in attributes')}
            </h3>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto pr-1 custom-scrollbar">
            {/* 1. Create target classes */}
            <section className="rounded-lg border border-neutral-200 bg-neutral-50/60 p-3 dark:border-neutral-700 dark:bg-neutral-800/40">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h4 className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                  {t('workspace.targetClassCreation', '1. Create target classes')}
                </h4>
                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  {mergeTargetDrafts.length} {t('workspace.created', 'created')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  value={newTargetClassName}
                  onChange={(event) => setNewTargetClassName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addMergeTargetDraft();
                    }
                  }}
                  placeholder={t('workspace.targetClassNamePlaceholder', 'Target class name')}
                  className="h-9 flex-1 text-sm"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 rounded-md px-3 text-sm font-semibold"
                  onClick={addMergeTargetDraft}
                  disabled={!newTargetClassName.trim()}
                >
                  <Plus className="mr-1 h-4 w-4" />
                  {t('common.add', 'Add')}
                </Button>
              </div>
              <div className="mt-2">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                    {t('workspace.originalClassNames', 'Original class names')}
                  </span>
                  <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
                    {t('workspace.clickToUseClassName', 'Click to use')}
                  </span>
                </div>
                <div className="flex max-h-16 flex-wrap gap-1 overflow-y-auto custom-scrollbar">
                  {allSourceClasses.map((sourceClass: any) => (
                    <button
                      key={sourceClass.id}
                      type="button"
                      title={sourceClass.name}
                      onClick={() => setNewTargetClassName(sourceClass.name)}
                      className="rounded border border-neutral-200 bg-white px-2 py-1 text-[10px] text-neutral-600 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:border-blue-700 dark:hover:bg-blue-950/30 dark:hover:text-blue-300"
                    >
                      {sourceClass.name}
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* 2. Map source classes to target classes */}
            <section className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h4 className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                  {t('workspace.classMapping', '2. Map source classes to target classes')}
                </h4>
                <span className={`text-[11px] font-medium ${mergeMappingComplete ? 'text-blue-600 dark:text-blue-400' : 'text-neutral-500 dark:text-neutral-400'}`}>
                  {mergeAssignedSourceCount}/{allSourceClasses.length} {t('workspace.assigned', 'assigned')}
                </span>
              </div>
              <div ref={mergeMappingGridRef} className="relative grid min-h-[220px] grid-cols-2 gap-4">
                <svg className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible" aria-hidden="true">
                  {mergeConnectionLines.map((line) => {
                    const curveOffset = Math.max(28, (line.x2 - line.x1) / 2);
                    const path = `M ${line.x1} ${line.y1} C ${line.x1 + curveOffset} ${line.y1}, ${line.x2 - curveOffset} ${line.y2}, ${line.x2} ${line.y2}`;
                    return (
                      <g
                        key={`${line.sourceId}-${line.targetId}`}
                        className="pointer-events-auto cursor-pointer"
                        role="button"
                        aria-label={t('workspace.removeMapping', 'Click to remove mapping')}
                        onClick={(event) => {
                          event.stopPropagation();
                          setMergeSourceTargetMap((previous) => {
                            const next = { ...previous };
                            delete next[line.sourceId];
                            return next;
                          });
                        }}
                      >
                        <title>{t('workspace.removeMapping', 'Click to remove mapping')}</title>
                        <path d={path} fill="none" stroke="transparent" strokeWidth="12" />
                        <path d={path} fill="none" stroke={line.color} strokeWidth="2.5" strokeLinecap="round" />
                        <circle cx={line.x2} cy={line.y2} r="3.5" fill={line.color} />
                      </g>
                    );
                  })}
                </svg>
                <div
                  ref={mergeSourceListRef}
                  className="relative z-20 min-w-0"
                  onPointerDown={startMergeSourceSelection}
                  onPointerMove={updateMergeSourceSelection}
                  onPointerUp={finishMergeSourceSelection}
                  onPointerCancel={finishMergeSourceSelection}
                >
                  <p className="mb-2 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                    {t('workspace.sourceClasses', 'Source classes')}
                  </p>
                  <div
                    className="max-h-64 select-none space-y-1 overflow-y-auto rounded-md border border-neutral-200 p-1.5 dark:border-neutral-700"
                    onScroll={recalculateMergeConnectionLines}
                  >
                    {allSourceClasses.map((sourceClass: any) => {
                      const targetId = mergeSourceTargetMap[sourceClass.id];
                      const target = mergeTargetDrafts.find((candidate) => candidate.id === targetId);
                      const isSelected = mergeSelectedSourceIds.has(sourceClass.id);
                      return (
                        <div
                          key={sourceClass.id}
                          data-merge-source-card="true"
                          ref={(element) => { mergeSourceRefs.current[sourceClass.id] = element; }}
                          onClick={(event) => {
                            if (mergeSuppressNextSourceClickRef.current) {
                              mergeSuppressNextSourceClickRef.current = false;
                              return;
                            }
                            if (event.ctrlKey || event.metaKey) {
                              setMergeSelectedSourceIds((previous) => {
                                const next = new Set(previous);
                                if (next.has(sourceClass.id)) next.delete(sourceClass.id);
                                else next.add(sourceClass.id);
                                return next;
                              });
                            } else {
                              setMergeSelectedSourceIds(new Set([sourceClass.id]));
                            }
                          }}
                          className={`relative z-10 flex cursor-crosshair items-center gap-2 rounded-md border px-2 py-1.5 text-xs active:cursor-crosshair ${
                            isSelected
                              ? 'border-blue-500 bg-blue-100 ring-1 ring-blue-300 dark:border-blue-500 dark:bg-blue-950/50 dark:ring-blue-700'
                              : target
                                ? 'border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/30'
                                : 'border-transparent hover:border-neutral-200 hover:bg-neutral-50 dark:hover:border-neutral-700 dark:hover:bg-neutral-800'
                          }`}
                        >
                          <span
                            data-merge-source-drag-handle="true"
                            draggable
                            title={t('workspace.dragToTarget', 'Drag to target class')}
                            onDragStart={(event) => {
                              const sourceIds = mergeSelectedSourceIds.has(sourceClass.id)
                                ? Array.from(mergeSelectedSourceIds)
                                : [sourceClass.id];
                              setMergeSelectedSourceIds(new Set(sourceIds));
                              event.dataTransfer.setData('application/x-multianno-source-ids', JSON.stringify(sourceIds));
                              event.dataTransfer.setData('text/plain', sourceClass.id);
                              event.dataTransfer.effectAllowed = 'move';
                            }}
                            className="flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-neutral-400 hover:text-blue-600 active:cursor-grabbing dark:text-neutral-500 dark:hover:text-blue-400"
                          >
                            <GripVertical className="h-3.5 w-3.5" />
                          </span>
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: sourceClass.color }} />
                          <span className="min-w-0 flex-1 truncate font-medium">{sourceClass.name}</span>
                          {target && (
                            <span className="flex max-w-[46%] items-center gap-1 truncate text-[10px] text-blue-600 dark:text-blue-400">
                              <ArrowRight className="h-3 w-3 shrink-0" />
                              <span className="truncate">{target.name}</span>
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {mergeSourceSelectionRect && (
                    <div
                      className="pointer-events-none absolute z-30 rounded border border-blue-500 bg-blue-500/10"
                      style={{
                        left: mergeSourceSelectionRect.left,
                        top: mergeSourceSelectionRect.top,
                        width: mergeSourceSelectionRect.width,
                        height: mergeSourceSelectionRect.height,
                      }}
                    />
                  )}
                </div>

                <div className="relative z-20 min-w-0">
                  <p className="mb-2 text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                    {t('workspace.targetClasses', 'Target classes')}
                  </p>
                  <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-md border border-neutral-200 p-1.5 dark:border-neutral-700" onScroll={recalculateMergeConnectionLines}>
                    {mergeTargetDrafts.length === 0 && (
                      <p className="p-4 text-center text-xs text-neutral-400">
                        {t('workspace.addTargetClassHint', 'Add a target class above.')}
                      </p>
                    )}
                    {mergeTargetDrafts.map((target) => {
                      const assignedCount = Object.values(mergeSourceTargetMap).filter((targetId) => targetId === target.id).length;
                      return (
                        <div
                          key={target.id}
                          ref={(element) => { mergeTargetRefs.current[target.id] = element; }}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) => {
                            event.preventDefault();
                            const sourceIds = getMergeSourceIdsFromDrop(event);
                            if (sourceIds.length > 0) {
                              setMergeSourceTargetMap((previous) => ({
                                ...previous,
                                ...Object.fromEntries(sourceIds.map((sourceId) => [sourceId, target.id])),
                              }));
                              setMergeSelectedSourceIds(new Set());
                            }
                          }}
                          className="rounded-md border border-neutral-200 bg-neutral-50 p-1.5 dark:border-neutral-700 dark:bg-neutral-800/60"
                        >
                          <div className="flex items-center gap-2">
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: target.color }} />
                            <span className="min-w-0 flex-1 truncate text-xs font-semibold">{target.name}</span>
                            <span className="text-[10px] text-neutral-500 dark:text-neutral-400">{assignedCount}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 w-6 p-0 text-neutral-400 hover:text-red-600"
                              onClick={() => {
                                setMergeTargetDrafts((previous) => previous.filter((candidate) => candidate.id !== target.id));
                                setMergeSourceTargetMap((previous) => Object.fromEntries(
                                  Object.entries(previous).filter(([, targetId]) => targetId !== target.id),
                                ));
                                setMergeTargetAttributeNames((previous) => {
                                  const next = { ...previous };
                                  delete next[target.id];
                                  return next;
                                });
                                setMergeTargetNoneValueOverrides((previous) => {
                                  const next = { ...previous };
                                  delete next[target.id];
                                  return next;
                                });
                                setMergeDeletedTargetAttributeIds((previous) => {
                                  const next = new Set(previous);
                                  next.delete(target.id);
                                  return next;
                                });
                              }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      const sourceIds = getMergeSourceIdsFromDrop(event);
                      if (sourceIds.length > 0) keepMergeSourceClasses(sourceIds);
                    }}
                    className="mt-2 rounded-md border border-dashed border-neutral-300 px-2 py-1.5 text-center text-[10px] text-neutral-500 dark:border-neutral-600 dark:text-neutral-400"
                  >
                    {t('workspace.dropToKeep', 'Drop here to keep')}
                  </div>
                </div>
              </div>
            </section>

            {/* 3. Attribute settings appears only after every source is mapped */}
            {mergeMappingComplete && (
              <section className="rounded-lg border border-neutral-200 bg-neutral-50/60 p-3 dark:border-neutral-700 dark:bg-neutral-800/40">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h4 className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                    {t('workspace.attributeSettings', '3. Attribute settings')}
                  </h4>
                  <span className="text-[11px] text-blue-600 dark:text-blue-400">
                    {t('workspace.mappingComplete', 'Mapping complete')}
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {([
                    ['single', t('workspace.oneSharedAttribute', 'One attribute for all')],
                    ['perTarget', t('workspace.attributePerTarget', 'One attribute per target')],
                  ] as const).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={mergeAttributeMode === mode}
                      onClick={() => setMergeAttributeMode(mode)}
                      className={`rounded-md border px-3 py-2.5 text-left text-xs font-semibold transition-colors ${mergeAttributeMode === mode ? 'border-blue-400 bg-blue-600 text-white shadow-sm dark:border-blue-500 dark:bg-blue-600' : 'border-neutral-200 bg-white text-neutral-600 hover:border-blue-300 hover:bg-blue-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:border-blue-700 dark:hover:bg-blue-950/30'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {mergeAttributeMode === 'single' ? (
                  <div className="mt-3">
                    <div className="grid items-start gap-2 sm:grid-cols-2">
                      <div>
                        <Label className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                          {t('workspace.attributeName', 'Attribute name')}
                        </Label>
                        <Input
                          value={mergeAttrName}
                          onChange={(event) => setMergeAttrName(event.target.value)}
                          placeholder={t('workspace.attributeNamePlaceholder', 'e.g. source_class')}
                          className="mt-1 h-9 text-sm"
                        />
                      </div>
                      <div>
                        <Label className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                          {t('workspace.attributeValues', 'Attribute values')}
                        </Label>
                        <div className="mt-1 max-h-48 space-y-1.5 overflow-y-auto custom-scrollbar">
                          {mappedSourceClasses.map((sourceClass: any) => (
                            <div key={sourceClass.id} className="rounded-md border border-neutral-200 bg-white p-2 dark:border-neutral-700 dark:bg-neutral-900">
                              <div className="flex items-center gap-2">
                                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: sourceClass.color }} />
                                <Input
                                  value={getMergeAttributeValue(sourceClass)}
                                  onChange={(event) => setMergeAttributeValueOverrides((previous) => ({ ...previous, [sourceClass.id]: event.target.value }))}
                                  className="h-8 flex-1 text-xs"
                                />
                              </div>
                              <div className="mt-1 text-[10px] text-neutral-500 dark:text-neutral-400">
                                {t('workspace.sourceClass', 'Source class')}: <span className="font-medium text-neutral-700 dark:text-neutral-200">{sourceClass.name}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2">
                    {mergeAttributeTargets.length === 0 && (
                      <p className="rounded-md border border-dashed border-neutral-300 p-3 text-center text-xs text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
                        {t('workspace.noAttributesConfigured', 'No target attributes configured')}
                      </p>
                    )}
                    {mergeAttributeTargets.map((target) => {
                      const values = mappedSourceClasses
                        .filter((sourceClass: any) => mergeSourceTargetMap[sourceClass.id] === target.id);
                      return (
                        <div key={target.id} className="rounded-md border border-neutral-200 bg-white p-2.5 dark:border-neutral-700 dark:bg-neutral-900">
                          <div className="mt-2 grid items-start gap-3 sm:grid-cols-2">
                            <div>
                              <Label className="text-[10px] font-medium text-neutral-600 dark:text-neutral-300">
                                {t('workspace.attributeName', 'Attribute name')}
                              </Label>
                              <Input
                                value={mergeTargetAttributeNames[target.id] || ''}
                                onChange={(event) => setMergeTargetAttributeNames((previous) => ({ ...previous, [target.id]: event.target.value }))}
                                placeholder={t('workspace.attributeNamePlaceholder', 'Attribute name')}
                                className="mt-1 h-8 text-xs"
                              />
                              <div className="mt-1 flex items-center gap-1 text-[10px] text-neutral-500 dark:text-neutral-400">
                                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: target.color }} />
                                {t('workspace.targetClass', 'Target class')}: <span className="font-medium text-neutral-700 dark:text-neutral-200">{target.name}</span>
                              </div>
                            </div>
                            <div>
                              <div className="flex items-center justify-between gap-2">
                                <Label className="text-[10px] font-medium text-neutral-600 dark:text-neutral-300">
                                  {t('workspace.attributeValues', 'Attribute values')}
                                </Label>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  title={t('workspace.deleteAttribute', 'Delete attribute')}
                                  aria-label={t('workspace.deleteAttribute', 'Delete attribute')}
                                  className="h-5 w-5 p-0 text-neutral-400 hover:text-red-600"
                                  onClick={() => setMergeDeletedTargetAttributeIds((previous) => {
                                    const next = new Set(previous);
                                    next.add(target.id);
                                    return next;
                                  })}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                              <div className="mt-1.5 max-h-40 space-y-1.5 overflow-y-auto custom-scrollbar">
                                {values.map((sourceClass: any) => (
                                  <div key={sourceClass.id} className="rounded border border-neutral-200 p-1.5 dark:border-neutral-700">
                                    <Input
                                      value={getMergeAttributeValue(sourceClass)}
                                      onChange={(event) => setMergeAttributeValueOverrides((previous) => ({ ...previous, [sourceClass.id]: event.target.value }))}
                                      className="h-7 text-xs"
                                    />
                                    <div className="mt-1 text-[10px] text-neutral-500 dark:text-neutral-400">
                                      {t('workspace.sourceClass', 'Source class')}: <span className="font-medium text-neutral-700 dark:text-neutral-200">{sourceClass.name}</span>
                                    </div>
                                  </div>
                                ))}
                                <div className="rounded border border-neutral-200 p-1.5 dark:border-neutral-700">
                                  <Input
                                    value={getMergeNoneAttributeValue(target)}
                                    onChange={(event) => setMergeTargetNoneValueOverrides((previous) => ({ ...previous, [target.id]: event.target.value }))}
                                    className="h-7 text-xs"
                                  />
                                  <div className="mt-1 text-[10px] text-neutral-500 dark:text-neutral-400">
                                    {t('workspace.sourceClass', 'Source class')}: <span className="font-medium text-neutral-700 dark:text-neutral-200">
                                      {t('workspace.otherClasses', 'Other classes')}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>

          <div className="mt-4 flex shrink-0 items-center justify-end gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
            <Button
              variant="outline"
              size="sm"
              className="h-9 rounded-md px-4 text-sm font-semibold"
              onClick={() => {
                setShowMergeWithAttr(false);
                resetMergeWithAttributeDraft();
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              className="h-9 rounded-md bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-700"
              onClick={executeMergeWithAttribute}
              disabled={isProcessing || !mergeMappingComplete || !mergeAttributeNamesValid}
            >
              {isProcessing ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
              {t('common.confirm', 'Confirm')}
            </Button>
          </div>
        </div>
      </div>
    )}
    
    </div>
  );
}
