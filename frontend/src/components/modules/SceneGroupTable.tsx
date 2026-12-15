import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  RotateCcw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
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
  const [showFilters, setShowFilters] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [renderLimit, setRenderLimit] = useState(300);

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

  const resetColumns = () => {
    setColumnOrder(DEFAULT_COLUMN_ORDER);
    setHiddenColumns(new Set());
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
            <table className="w-full min-w-[1240px] border-collapse text-left text-[11px]">
              <thead className="sticky top-0 z-10 bg-neutral-50 text-[10px] uppercase tracking-wider text-neutral-500 dark:bg-neutral-800/95 dark:text-neutral-400">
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
                        return <td key={column.key} className="max-w-[180px] truncate px-3 py-2 font-mono font-medium" title={value}>{value}</td>;
                      }
                      if (column.key === 'imageName') {
                        return <td key={column.key} className="max-w-[260px] truncate px-3 py-2 font-mono" title={value}>{value}</td>;
                      }
                      if (column.key === 'views') {
                        return <td key={column.key} className="min-w-[190px] px-3 py-2 text-neutral-700 dark:text-neutral-200">{value}</td>;
                      }
                      return (
                        <td
                          key={column.key}
                          className={`whitespace-nowrap px-3 py-2 font-mono text-neutral-600 dark:text-neutral-300 ${column.numeric ? 'text-right' : ''}`}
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
          style={{ width: '520px', maxWidth: 'calc(100vw - 32px)' }}
          disableBackdropBlur
        >
          <DialogHeader>
            <DialogTitle>{t('sceneGroupManager.columnOrder', 'Column order')}</DialogTitle>
          </DialogHeader>
          <div className="mb-2 grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-3 text-[10px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            <span>{t('sceneGroupManager.column', 'Column')}</span>
            <span>{t('sceneGroupManager.visible', 'Visible')}</span>
            <span>{t('sceneGroupManager.order', 'Order')}</span>
          </div>
          <div className="max-h-[55vh] space-y-1 overflow-y-auto pr-1">
            {orderedColumns.map((column) => {
              const hidden = hiddenColumns.has(column.key);
              const index = columnOrder.indexOf(column.key);
              return (
                <div
                  key={column.key}
                  className={`grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 rounded-lg border px-3 py-1.5 text-sm ${
                    hidden
                      ? 'border-dashed border-neutral-200 bg-neutral-50/70 text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900/60 dark:text-neutral-400'
                      : 'border-neutral-200 bg-white dark:border-neutral-700 dark:bg-neutral-900'
                  }`}
                >
                  <span className="truncate">{t(column.labelKey)}</span>
                  <Checkbox
                    checked={!hidden}
                    onCheckedChange={() => toggleColumn(column.key)}
                    aria-label={t(column.labelKey)}
                  />
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0"
                      disabled={index <= 0}
                      onClick={() => moveColumn(column.key, 'up')}
                      aria-label={t('sceneGroupManager.moveColumnUp', 'Move up')}
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-6 w-6 p-0"
                      disabled={index >= orderedColumns.length - 1}
                      onClick={() => moveColumn(column.key, 'down')}
                      aria-label={t('sceneGroupManager.moveColumnDown', 'Move down')}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-end pt-2">
            <Button type="button" variant="outline" size="sm" onClick={resetColumns}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              {t('common.reset', 'Reset')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
