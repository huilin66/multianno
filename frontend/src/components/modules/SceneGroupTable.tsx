import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  ChevronsUpDown,
  Eye,
  EyeOff,
  GripVertical,
  RotateCcw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';

export interface SceneGroupTableRow {
  key: string;
  sceneGroup: string;
  imageName: string;
  views: string;
  width?: string | number;
  height?: string | number;
  latitude?: string | number;
  longitude?: string | number;
  altitude?: string | number;
  heading?: string | number;
  utc?: string | number;
}

type SceneGroupTableColumnKey =
  | 'sceneGroup'
  | 'imageName'
  | 'views'
  | 'width'
  | 'height'
  | 'latitude'
  | 'longitude'
  | 'altitude'
  | 'heading'
  | 'utc';

type SortDirection = 'asc' | 'desc';

interface SortState {
  key: SceneGroupTableColumnKey;
  direction: SortDirection;
}

interface SceneGroupTableColumn {
  key: SceneGroupTableColumnKey;
  labelKey: string;
  numeric?: boolean;
}

const COLUMNS: SceneGroupTableColumn[] = [
  { key: 'sceneGroup', labelKey: 'sceneGroupManager.sceneGroup' },
  { key: 'imageName', labelKey: 'sceneGroupManager.imageName' },
  { key: 'views', labelKey: 'sceneGroupManager.viewAndBands' },
  { key: 'width', labelKey: 'sceneGroupManager.imageWidth', numeric: true },
  { key: 'height', labelKey: 'sceneGroupManager.imageHeight', numeric: true },
  { key: 'latitude', labelKey: 'sceneGroupManager.latitude', numeric: true },
  { key: 'longitude', labelKey: 'sceneGroupManager.longitude', numeric: true },
  { key: 'altitude', labelKey: 'sceneGroupManager.altitude', numeric: true },
  { key: 'heading', labelKey: 'sceneGroupManager.heading', numeric: true },
  { key: 'utc', labelKey: 'sceneGroupManager.utc' },
];

const DEFAULT_COLUMN_ORDER = COLUMNS.map((column) => column.key);
const NUMERIC_COLUMNS = new Set(COLUMNS.filter((column) => column.numeric).map((column) => column.key));

const DEFAULT_COLUMN_WIDTHS: Record<SceneGroupTableColumnKey, number> = {
  sceneGroup: 220,
  imageName: 260,
  views: 240,
  width: 110,
  height: 110,
  latitude: 120,
  longitude: 120,
  altitude: 120,
  heading: 120,
  utc: 200,
};

const MIN_COLUMN_WIDTHS: Record<SceneGroupTableColumnKey, number> = {
  sceneGroup: 160,
  imageName: 160,
  views: 180,
  width: 88,
  height: 88,
  latitude: 96,
  longitude: 96,
  altitude: 96,
  heading: 96,
  utc: 150,
};

const cellText = (value: string | number | undefined) => (
  value === undefined || value === null || value === '' ? '—' : String(value)
);

interface SceneGroupTableProps {
  rows: SceneGroupTableRow[];
  matchedStems: Set<string> | null;
  selectedStem: string | null;
  onSelectStem: (stem: string) => void;
  onOpenScene: (stem: string) => void;
}

export function SceneGroupTable({
  rows,
  matchedStems,
  selectedStem,
  onSelectStem,
  onOpenScene,
}: SceneGroupTableProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Partial<Record<SceneGroupTableColumnKey, string>>>({});
  const [sort, setSort] = useState<SortState | null>(null);
  const [columnOrder, setColumnOrder] = useState<SceneGroupTableColumnKey[]>(DEFAULT_COLUMN_ORDER);
  const [hiddenColumns, setHiddenColumns] = useState<Set<SceneGroupTableColumnKey>>(new Set());
  const [columnWidths, setColumnWidths] = useState<Record<SceneGroupTableColumnKey, number>>(DEFAULT_COLUMN_WIDTHS);
  const [widthDrafts, setWidthDrafts] = useState<Partial<Record<SceneGroupTableColumnKey, string>>>({});
  const [showFilters, setShowFilters] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [resizingColumn, setResizingColumn] = useState<SceneGroupTableColumnKey | null>(null);
  const [renderLimit, setRenderLimit] = useState(300);

  const resizeRef = useRef<{
    key: SceneGroupTableColumnKey;
    startX: number;
    startWidth: number;
  } | null>(null);
  const dragColumnRef = useRef<SceneGroupTableColumnKey | null>(null);

  const orderedColumns = useMemo(() => {
    const byKey = new Map(COLUMNS.map((column) => [column.key, column]));
    return columnOrder
      .map((key) => byKey.get(key))
      .filter((column): column is SceneGroupTableColumn => Boolean(column));
  }, [columnOrder]);
  const visibleColumns = useMemo(
    () => orderedColumns.filter((column) => !hiddenColumns.has(column.key)),
    [hiddenColumns, orderedColumns],
  );
  const getColumnWidth = (key: SceneGroupTableColumnKey) => columnWidths[key] ?? DEFAULT_COLUMN_WIDTHS[key];
  const tableWidth = visibleColumns.reduce((sum, column) => sum + getColumnWidth(column.key), 0);
  const activeFilters = useMemo(
    () => Object.entries(filters)
      .map(([key, value]) => [key as SceneGroupTableColumnKey, String(value ?? '').trim()] as const)
      .filter(([, value]) => Boolean(value)),
    [filters],
  );

  const filteredRows = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (matchedStems && !matchedStems.has(row.sceneGroup)) return false;
      if (normalizedSearch) {
        const searchable = COLUMNS
          .map((column) => cellText(row[column.key]))
          .join(' ')
          .toLowerCase();
        if (!searchable.includes(normalizedSearch)) return false;
      }
      return activeFilters.every(([key, value]) => (
        cellText(row[key]).toLowerCase().includes(value.toLowerCase())
      ));
    });
  }, [activeFilters, matchedStems, rows, search]);

  const sortedRows = useMemo(() => {
    if (!sort) return filteredRows;
    const direction = sort.direction === 'asc' ? 1 : -1;
    return [...filteredRows].sort((left, right) => {
      const leftValue = left[sort.key];
      const rightValue = right[sort.key];
      if (NUMERIC_COLUMNS.has(sort.key)) {
        const leftNumber = Number(leftValue);
        const rightNumber = Number(rightValue);
        const leftFinite = Number.isFinite(leftNumber);
        const rightFinite = Number.isFinite(rightNumber);
        if (leftFinite && rightFinite && leftNumber !== rightNumber) {
          return (leftNumber - rightNumber) * direction;
        }
        if (leftFinite !== rightFinite) return leftFinite ? -1 : 1;
      }
      return cellText(leftValue).localeCompare(cellText(rightValue), undefined, {
        numeric: true,
        sensitivity: 'base',
      }) * direction;
    });
  }, [filteredRows, sort]);

  useEffect(() => {
    setRenderLimit(300);
  }, [search, filters, sort, matchedStems]);

  useEffect(() => {
    if (!columnsOpen) return;
    setWidthDrafts(Object.fromEntries(
      orderedColumns.map((column) => [column.key, String(getColumnWidth(column.key))]),
    ) as Partial<Record<SceneGroupTableColumnKey, string>>);
    // Width drafts are refreshed only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnsOpen]);

  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const resize = resizeRef.current;
      if (!resize) return;
      const nextWidth = Math.max(
        MIN_COLUMN_WIDTHS[resize.key],
        Math.round(resize.startWidth + event.clientX - resize.startX),
      );
      setColumnWidths((previous) => ({ ...previous, [resize.key]: nextWidth }));
    };
    const handleEnd = () => {
      if (!resizeRef.current) return;
      resizeRef.current = null;
      setResizingColumn(null);
      document.body.style.cursor = '';
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      document.body.style.cursor = '';
    };
  }, []);

  const totalFiltered = sortedRows.length;
  const pageRows = sortedRows.slice(0, renderLimit);
  const hasConstraint = Boolean(search.trim()) || activeFilters.length > 0 || Boolean(matchedStems);
  const hasAnyRows = rows.length > 0;

  const toggleSort = (key: SceneGroupTableColumnKey) => {
    setSort((previous) => {
      if (previous?.key === key) {
        return { key, direction: previous.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: 'asc' };
    });
  };

  const startColumnResize = (
    event: ReactPointerEvent<HTMLSpanElement>,
    key: SceneGroupTableColumnKey,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    resizeRef.current = {
      key,
      startX: event.clientX,
      startWidth: getColumnWidth(key),
    };
    setResizingColumn(key);
    document.body.style.cursor = 'col-resize';
  };

  const toggleColumn = (key: SceneGroupTableColumnKey) => {
    setHiddenColumns((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      // Keep at least one visible column.
      if (next.size >= COLUMNS.length) return previous;
      return next;
    });
  };

  const moveColumn = (key: SceneGroupTableColumnKey, direction: 'up' | 'down') => {
    setColumnOrder((previous) => {
      const index = previous.indexOf(key);
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (index < 0 || targetIndex < 0 || targetIndex >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
      return next;
    });
  };

  const moveColumnToEdge = (key: SceneGroupTableColumnKey, edge: 'first' | 'last') => {
    setColumnOrder((previous) => {
      const index = previous.indexOf(key);
      if (index < 0) return previous;
      const next = [...previous];
      next.splice(index, 1);
      if (edge === 'first') next.unshift(key);
      else next.push(key);
      return next;
    });
  };

  const handleColumnDragStart = (
    event: ReactDragEvent<HTMLDivElement>,
    key: SceneGroupTableColumnKey,
  ) => {
    dragColumnRef.current = key;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
  };

  const handleColumnDrop = (
    event: ReactDragEvent<HTMLDivElement>,
    targetKey: SceneGroupTableColumnKey,
  ) => {
    event.preventDefault();
    const sourceKey = dragColumnRef.current
      || (event.dataTransfer.getData('text/plain') as SceneGroupTableColumnKey);
    dragColumnRef.current = null;
    if (!sourceKey || sourceKey === targetKey) return;
    setColumnOrder((previous) => {
      const fromIndex = previous.indexOf(sourceKey);
      const toIndex = previous.indexOf(targetKey);
      if (fromIndex < 0 || toIndex < 0) return previous;
      const next = [...previous];
      next.splice(fromIndex, 1);
      next.splice(toIndex, 0, sourceKey);
      return next;
    });
  };

  const commitColumnWidth = (key: SceneGroupTableColumnKey) => {
    const draft = widthDrafts[key] ?? String(getColumnWidth(key));
    const parsed = Number(draft);
    const nextWidth = Number.isFinite(parsed) && parsed > 0
      ? Math.max(MIN_COLUMN_WIDTHS[key], Math.round(parsed))
      : getColumnWidth(key);
    setColumnWidths((previous) => ({ ...previous, [key]: nextWidth }));
    setWidthDrafts((previous) => ({ ...previous, [key]: String(nextWidth) }));
  };

  const resetColumnOrder = () => setColumnOrder(DEFAULT_COLUMN_ORDER);
  const resetColumnWidths = () => {
    setColumnWidths(DEFAULT_COLUMN_WIDTHS);
    setWidthDrafts(Object.fromEntries(
      COLUMNS.map((column) => [column.key, String(DEFAULT_COLUMN_WIDTHS[column.key])]),
    ) as Partial<Record<SceneGroupTableColumnKey, string>>);
  };
  const clearFilters = () => {
    setSearch('');
    setFilters({});
  };

  return (
    <>
      <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 px-4 py-3 dark:border-neutral-800">
          <Button
            type="button"
            variant="outline"
            className="h-9 px-3 text-xs"
            onClick={() => setColumnsOpen(true)}
            title={t('sceneGroupManager.columnsSettings', 'Columns Settings')}
          >
            <Settings2 className="mr-1.5 h-3.5 w-3.5" />
            {t('sceneGroupManager.columnsSettings', 'Columns Settings')}
          </Button>
          <div className="flex h-9 items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-2.5 dark:border-neutral-700 dark:bg-neutral-900">
            <Switch
              checked={showFilters}
              onCheckedChange={setShowFilters}
              aria-label={t('sceneGroupManager.filterToggle', 'Filter')}
              className="scale-75"
            />
            <span className="whitespace-nowrap text-xs text-neutral-700 dark:text-neutral-200">
              {t('sceneGroupManager.filterToggle', 'Filter')}
            </span>
          </div>
          {hasConstraint && (
            <button
              type="button"
              onClick={clearFilters}
              className="text-[11px] font-medium text-primary hover:underline"
            >
              {t('sceneGroupManager.clearFilters', 'Clear filters')}
            </button>
          )}
          <div className="relative ml-auto min-w-[220px] max-w-[360px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('sceneGroupManager.search')}
              className="h-9 pl-8 pr-8 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                title={t('sceneGroupManager.clearSearch')}
                aria-label={t('sceneGroupManager.clearSearch')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <span className="font-mono text-[10px] text-neutral-500 dark:text-neutral-400">
            {totalFiltered}/{rows.length} {t('sceneGroupManager.images')}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-auto custom-scrollbar">
          {pageRows.length === 0 ? (
            <div className="flex h-full min-h-[180px] items-center justify-center px-6 text-center text-xs text-neutral-500 dark:text-neutral-400">
              {hasAnyRows && hasConstraint
                ? t('sceneGroupManager.noMatches')
                : t('sceneGroupManager.noImages')}
            </div>
          ) : (
            <table
              className="table-fixed border-collapse text-left text-[11px]"
              style={{ width: `${tableWidth}px`, minWidth: `${tableWidth}px` }}
            >
              <colgroup>
                {visibleColumns.map((column) => (
                  <col key={column.key} style={{ width: `${getColumnWidth(column.key)}px` }} />
                ))}
              </colgroup>
              <thead className="sticky top-0 z-10 bg-neutral-50 text-[10px] uppercase tracking-wider text-neutral-500 dark:bg-neutral-800/95 dark:text-neutral-400 [&_th]:relative">
                <tr>
                  {visibleColumns.map((column) => {
                    const active = sort?.key === column.key;
                    return (
                      <th
                        key={column.key}
                        className={`whitespace-nowrap border-b border-neutral-200 px-3 py-2.5 font-semibold dark:border-neutral-800 ${column.numeric ? 'text-right' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleSort(column.key)}
                          className={`inline-flex items-center gap-1 ${column.numeric ? 'ml-auto' : ''} ${active ? 'text-foreground' : ''}`}
                        >
                          {t(column.labelKey)}
                          {active
                            ? (sort.direction === 'asc'
                              ? <ChevronUp className="h-3 w-3" />
                              : <ChevronDown className="h-3 w-3" />)
                            : <ChevronsUpDown className="h-3 w-3 opacity-30" />}
                        </button>
                        <span
                          onPointerDown={(event) => startColumnResize(event, column.key)}
                          className={`absolute right-[-3px] top-0 z-20 h-full w-2 cursor-col-resize transition-colors ${
                            resizingColumn === column.key ? 'bg-blue-500' : 'bg-transparent hover:bg-blue-400/60'
                          }`}
                          aria-label={t('sceneGroupManager.resizeColumn', 'Resize column')}
                          title={t('sceneGroupManager.resizeColumn', 'Resize column')}
                        />
                      </th>
                    );
                  })}
                </tr>
                {showFilters && (
                  <tr className="bg-white dark:bg-neutral-900">
                    {visibleColumns.map((column) => (
                      <th key={column.key} className="border-b border-neutral-100 px-2 py-1.5 dark:border-neutral-800/60">
                        <Input
                          value={filters[column.key] ?? ''}
                          onChange={(event) => setFilters((previous) => ({
                            ...previous,
                            [column.key]: event.target.value,
                          }))}
                          placeholder={t('sceneGroupManager.filterColumn', 'Filter')}
                          className="h-7 text-[10px]"
                        />
                      </th>
                    ))}
                  </tr>
                )}
              </thead>
              <tbody className="divide-y divide-neutral-100 dark:divide-neutral-800">
                {pageRows.map((row) => (
                  <tr
                    key={row.key}
                    onClick={() => onSelectStem(row.sceneGroup)}
                    onDoubleClick={() => onOpenScene(row.sceneGroup)}
                    className={selectedStem === row.sceneGroup
                      ? 'cursor-pointer bg-blue-100/80 shadow-[inset_3px_0_0_#2563eb] transition-colors dark:bg-blue-950/50 dark:shadow-[inset_3px_0_0_#60a5fa]'
                      : 'cursor-pointer transition-colors hover:bg-blue-50/60 dark:hover:bg-blue-950/20'}
                    title={t('sceneGroupManager.tableRowHint')}
                  >
                    {visibleColumns.map((column) => {
                      const value = cellText(row[column.key]);
                      if (column.key === 'sceneGroup') {
                        return <td key={column.key} className="truncate px-3 py-2 font-mono font-medium" title={value}>{value}</td>;
                      }
                      if (column.key === 'imageName') {
                        return <td key={column.key} className="truncate px-3 py-2 font-mono" title={value}>{value}</td>;
                      }
                      if (column.key === 'views') {
                        return <td key={column.key} className="truncate px-3 py-2 text-neutral-700 dark:text-neutral-200" title={value}>{value}</td>;
                      }
                      return (
                        <td
                          key={column.key}
                          className={`truncate px-3 py-2 font-mono text-neutral-600 dark:text-neutral-300 ${column.numeric ? 'text-right' : ''}`}
                          title={value}
                        >
                          {value}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-neutral-200 px-3 py-2 text-[10px] text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
          <span>{t('taxonomyDashboard.showingRows', { shown: pageRows.length, total: totalFiltered })}</span>
          {renderLimit < totalFiltered && (
            <Button size="xs" variant="outline" className="h-7" onClick={() => setRenderLimit((value) => value + 300)}>
              {t('taxonomyDashboard.loadMoreRows')}
            </Button>
          )}
        </div>
      </div>

      <Dialog open={columnsOpen} onOpenChange={setColumnsOpen}>
        <DialogContent
          className="max-w-none"
          style={{ width: '640px', maxWidth: 'calc(100vw - 32px)' }}
          disableBackdropBlur
        >
          <DialogHeader>
            <DialogTitle>{t('sceneGroupManager.columnOrder', 'Column order')}</DialogTitle>
          </DialogHeader>
          <div className="mb-2 grid grid-cols-[minmax(0,1fr)_84px_auto_auto] items-center gap-3 px-3 text-[10px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            <span>{t('sceneGroupManager.column', 'Column')}</span>
            <span>{t('sceneGroupManager.columnWidth', 'Width')}</span>
            <span>{t('sceneGroupManager.visible', 'Visible')}</span>
            <span>{t('sceneGroupManager.order', 'Order')}</span>
          </div>
          <div className="max-h-[55vh] space-y-1 overflow-y-auto pr-1">
            {orderedColumns.map((column) => {
              const hidden = hiddenColumns.has(column.key);
              const index = columnOrder.indexOf(column.key);
              const movableColumns = orderedColumns.filter((item) => !hiddenColumns.has(item.key));
              const movableIndex = movableColumns.findIndex((item) => item.key === column.key);
              const canMove = !hidden && movableIndex >= 0;
              const isFirst = !canMove || movableIndex === 0;
              const isLast = !canMove || movableIndex === movableColumns.length - 1;
              return (
                <div
                  key={column.key}
                  draggable={!hidden}
                  onDragStart={hidden ? undefined : (event) => handleColumnDragStart(event, column.key)}
                  onDragOver={hidden ? undefined : (event) => event.preventDefault()}
                  onDrop={hidden ? undefined : (event) => handleColumnDrop(event, column.key)}
                  className={`grid grid-cols-[minmax(0,1fr)_84px_auto_auto] items-center gap-3 rounded-lg border px-3 py-1.5 text-sm ${
                    hidden
                      ? 'border-dashed border-neutral-200 bg-neutral-50/70 text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900/60 dark:text-neutral-400'
                      : 'border-neutral-200 bg-white active:cursor-grabbing dark:border-neutral-700 dark:bg-neutral-900'
                  }`}
                >
                  <div className={`flex min-w-0 items-center gap-2 ${hidden ? '' : 'cursor-grab'}`}>
                    <GripVertical className="h-4 w-4 shrink-0 text-neutral-400" aria-hidden="true" />
                    <span className="truncate">{t(column.labelKey)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Input
                      type="number"
                      min={MIN_COLUMN_WIDTHS[column.key]}
                      step="1"
                      value={widthDrafts[column.key] ?? String(getColumnWidth(column.key))}
                      onChange={(event) => setWidthDrafts((previous) => ({
                        ...previous,
                        [column.key]: event.target.value,
                      }))}
                      onBlur={() => commitColumnWidth(column.key)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          commitColumnWidth(column.key);
                        }
                      }}
                      className="h-7 w-16 text-center text-xs"
                      aria-label={`${t(column.labelKey)} ${t('sceneGroupManager.columnWidth', 'Width')}`}
                    />
                    <span className="text-[10px] text-neutral-400">px</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0"
                    onClick={() => toggleColumn(column.key)}
                    title={hidden
                      ? t('sceneGroupManager.showColumn', 'Show column')
                      : t('sceneGroupManager.hideColumn', 'Hide column')}
                    aria-label={hidden
                      ? t('sceneGroupManager.showColumn', 'Show column')
                      : t('sceneGroupManager.hideColumn', 'Hide column')}
                  >
                    {hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </Button>
                  <div className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0"
                      disabled={isFirst}
                      onClick={() => moveColumnToEdge(column.key, 'first')}
                      title={t('sceneGroupManager.moveColumnFirst', 'Move to first')}
                      aria-label={t('sceneGroupManager.moveColumnFirst', 'Move to first')}
                    >
                      <ChevronsUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0"
                      disabled={isFirst}
                      onClick={() => moveColumn(column.key, 'up')}
                      title={t('sceneGroupManager.moveColumnUp', 'Move up')}
                      aria-label={t('sceneGroupManager.moveColumnUp', 'Move up')}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0"
                      disabled={isLast}
                      onClick={() => moveColumn(column.key, 'down')}
                      title={t('sceneGroupManager.moveColumnDown', 'Move down')}
                      aria-label={t('sceneGroupManager.moveColumnDown', 'Move down')}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0"
                      disabled={isLast}
                      onClick={() => moveColumnToEdge(column.key, 'last')}
                      title={t('sceneGroupManager.moveColumnLast', 'Move to last')}
                      aria-label={t('sceneGroupManager.moveColumnLast', 'Move to last')}
                    >
                      <ChevronsDown className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-between gap-2 pt-3">
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={resetColumnOrder}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                {t('sceneGroupManager.resetColumnOrder', 'Reset order')}
              </Button>
              <Button type="button" variant="outline" onClick={resetColumnWidths}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                {t('sceneGroupManager.resetColumnWidths', 'Reset widths')}
              </Button>
            </div>
            <Button type="button" onClick={() => setColumnsOpen(false)}>
              {t('common.confirm', 'Confirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
