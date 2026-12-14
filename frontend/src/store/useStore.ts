// src/store/useStore.ts
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { ProjectMetaContract } from '../config/contract';
import { AI_ENV_DEFAULTS, VLM_ENV_DEFAULTS } from '../config/env';
import { ensureUniqueAnnotationIds } from '../lib/annotationIds';
import type { QueryGroup, SceneGroupMatchMode } from '../components/modules/annotation/SceneGroupQuery';

// Match Windows Explorer-style ordering for scene names such as 1, 2, 10, 11.
export const naturalStringCompare = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
}).compare;

const isExplicitLabelFolderSource = (source?: string | null) => (
  Boolean(source && source !== 'workspace' && source !== 'none')
);

const normalizeWorkspacePath = (path: string) => path.trim().replace(/[\\/]+$/, '').toLowerCase();

const uniqueWorkspacePaths = (paths: string[]) => paths.filter((path, index, all) => (
  path.trim() && all.findIndex(other => normalizeWorkspacePath(other) === normalizeWorkspacePath(path)) === index
));

/** Scene Group filter created in the Scene Group Manager and applied globally. */
export const EMPTY_SCENE_GROUP_QUERY: QueryGroup = {
  id: 'root',
  scope: 'scene',
  join: 'all',
  children: [],
};

export interface FolderData {
  id: string;
  path: string;
  suffix: string;
  extension: string;
  rawProfile?: {
    kind?: 'camera_raw' | 'dng' | 'plain_raw';
    width?: number;
    height?: number;
    bit?: number;
    bitDepth?: number;
    pattern?: 'RGGB' | 'BGGR' | 'GRBG' | 'GBRG';
    bayer?: 'RGGB' | 'BGGR' | 'GRBG' | 'GBRG';
    packing?: 'u16' | 'u8' | 'mipi10' | 'mipi12';
  };
  files: File[];
  metadata: {
    height: number;
    width: number;
    bands: number;
    fileType: string;
    dataType: string;
    sceneGroupsLoaded?: number;
    sceneGroupsSkipped?: number;
  };
}

export interface FolderMetadata {
  path: string;
  folderName: string;
  files: {
    fileName: string;
    stem: string;
    width: number;
    height: number;
    bands: number;
    dtype: string;
  }[];
}

export interface ViewConfig {
  id: string;
  labelSource?: string;
  folderId: string;
  bands: number[]; 
  isMain: boolean;
  opacity: number;
  colormap?: 'gray' | 'jet' | 'viridis' | 'plasma' | 'inferno';
  transform: {
    offsetX: number;
    offsetY: number;
    scaleX: number;
    scaleY: number;
  };
  crop?: { t: number, r: number, b: number, l: number };
  settings?: {
    brightness?: number; // 0.5 - 2.0 (默认 1)
    contrast?: number;   // 0.5 - 2.0 (默认 1)
    saturation?: number; // 0 - 2 (默认 1)
    minMax?: [number, number]; // [min, max] 百分比拉伸，如 [0, 100]
    gamma?: number;
    enhancementMode?: 'manual' | 'he' | 'clahe';
    spatialFilter?: 'none' | 'sharpen';
    invert?: boolean;
    binarize?: { enabled: boolean; threshold: number };
    rawChannel?: 'ALL' | 'R' | 'G1' | 'G2' | 'B';
    displayBit?: number;
    blackLevel?: number;
    whiteLevel?: number;
    exposureGain?: number;
    wbEnabled?: boolean;
    wbR?: number;
    wbG?: number;
    wbB?: number;
  };
}

// 🌟 1. 扩充单体标注接口 (兼容最终的 shapes 数组内元素)
export interface Annotation {
  id: string;
  type: 'bbox' | 'polygon' | 'point' | 'line' | 'ellipse' |'circle' | 'oriented_bbox' | 'cuboid' | 'keypoints';
  points: { x: number; y: number }[]; 
  holes?: { x: number; y: number }[][];
  label: string;
  text?: string;
  stem: string; 
  difficult: boolean;
  occluded: boolean;
  truncated?: boolean;
  attributes: Record<string, string | number | boolean>;
  group_id?: string | number | null; // 🌟 新增：组合ID / 视觉定位ID
  track_id?: string | number | null; // 🌟 新增：追踪ID
  flags?: Record<string, any>;       // 🌟 新增：个体标志位
  sourceIndex?: number;              // 原始 JSON shapes 中的序号，用于跨窗口定位对象
  /** Read-only provenance for objects indexed from a secondary label folder. */
  sourcePath?: string;
}

const mergeDirtyAnnotationStems = (
  existing: string[] | undefined,
  stems: Iterable<string>,
) => Array.from(new Set([
  ...(existing || []),
  ...Array.from(stems).filter(Boolean),
]));

// 🌟 2. 新增：单张图像 (Stem) 级别的全局属性
export interface StemMetadata {
  tags: string[];                  // 对应 JSON 里的 image_tags
  text: string;                    // 对应 JSON 里的 text (全局描述)
  flags: Record<string, any>;      // 对应 JSON 里的全局 flags
}

export interface SavedAlignment {
  id: string;
  name: string;
  crop: { t: number; r: number; b: number; l: number };
  transform: { offsetX: number; offsetY: number; scaleX: number; scaleY: number };
}

const DEFAULT_VIEW_CROP = { t: 0, r: 100, b: 100, l: 0 };

const normalizeViewCrop = (view: ViewConfig): ViewConfig => {
  const rawTransform = (view.transform || {}) as ViewConfig['transform'] & {
    crop?: ViewConfig['crop'];
  };
  const { crop: legacyCrop, ...transform } = rawTransform;
  const scaleX = transform.scaleX ?? 1;

  return {
    ...view,
    transform: {
      offsetX: transform.offsetX ?? 0,
      offsetY: transform.offsetY ?? 0,
      scaleX,
      scaleY: transform.scaleY ?? scaleX,
    },
    crop: view.crop ?? legacyCrop ?? { ...DEFAULT_VIEW_CROP },
  };
};

export interface TaxonomyClass {
  id: string;          
  name: string;        
  color: string;       
  description?: string;
}

export interface TaxonomyAttribute {
  id: string;
  name: string;        
  type: 'boolean' | 'select' | 'text'; 
  options?: string[];  
  defaultValue?: string;
  applyToAll: boolean; 
}

export const DRAWING_OBJECT_EDITOR_FIELDS = [
  'class',
  'groupId',
  'trackId',
  'text',
  'attributes',
  'difficult',
  'occluded',
  'truncated',
] as const;

export type DrawingObjectEditorField = typeof DRAWING_OBJECT_EDITOR_FIELDS[number];
export type DrawingObjectEditorTemplate = 'standard' | 'quick' | 'custom';

// settings
export interface EditorSettings {
  showCrosshair: boolean; 
  showPixelValue: boolean;
  showLongCrosshair: boolean;
  continuousDrawing: boolean; 
  showToolLabels: boolean; 
  showGroupId: boolean;
  showTrackId: boolean;
  fillAnnotationShapes: boolean;
  att_show: boolean;
  att_hide_no: boolean;
  att_avoid_shape: boolean;
  drawingObjectEditorTemplate: DrawingObjectEditorTemplate;
  drawingObjectEditorVisibleFields: DrawingObjectEditorField[];
  maxViews: number;
  gridLayout: { rows: number; cols: number };
}

export interface ShortcutBinding {
  key: string;
  shift?: boolean;
  ctrl?: boolean;
}

export interface ShortcutSetting extends ShortcutBinding {
  secondary?: ShortcutBinding;
}

export const DEFAULT_SHORTCUTS_SETTINGS: Record<string, ShortcutSetting> = {
  bbox: {key:'r'},
  polygon: {key:'p'},
  ai_anno: {key:'i'},
  _sep1: {key: '__separator__'} as any,

  rbbox: {key:'r', shift: true},
  cuboid: {key:'d', shift: true},
  ellipse: {key:'e', shift: true},
  circle: {key:'c', shift: true},
  freemask: {key:'m', shift: true},
  point: {key:'p', shift: true},
  line: {key:'l', shift: true},
  lasso: {key:'s', shift: true},
  _sep2: {key: '__separator__'} as any,

  pan: {key:'w'},
  select: {key:'e'},
  cut: {key:'c'},
  cutout: {key:'t'}, 
  _sep3: {key: '__separator__'} as any,

  home: {key:'space'},
  prev: {key:'a', secondary: { key: 'arrowleft' }},
  next: {key:'d', secondary: { key: 'arrowright' }},
  _sep4: {key: '__separator__'} as any,
  undo: {key:'z', ctrl: true},
  redo: {key:'y', ctrl: true},
  copy: {key:'c', ctrl: true},
  paste: {key:'v', ctrl: true},
  delete: {key:'delete'},
  clear: {key:'delete',ctrl: true},
  save: {key:'s',ctrl: true},
}

type ActiveModule = 'workspace' | 'preload' | 'extent' | 'export' | 'meta' | 'createproject' | 'loadproject' | 'taxonomy' | 'scene_group_manager' | 'exchange_import' | 'exchange_export' | 'local_visualization' | 'pid_audit' | 'annotation_comparison';

export interface AppState {
  // project
  projectName: string;
  projectMetaPath: string | null;
  projectMetadata: FolderMetadata[]; 
  folders: FolderData[];
  views: ViewConfig[];
  workspacePath: string | null;
  taxonomyLabelSource: string;
  labelFolders: string[];
  /** Applied from the Scene Group Manager; filters the workspace scene list. */
  sceneGroupQuery: QueryGroup;
  /** Label folders the applied scene group query is evaluated against. */
  sceneGroupQuerySources: string[];
  /** `any` merges the selected sources, `all` requires every source to match. */
  sceneGroupQueryMatchMode: SceneGroupMatchMode;
  stems: string[];
  stemMetadata: Record<string, StemMetadata>; 
  sceneGroups: Record<string, Record<string, string>>;
  annotationLastSavedTime: string | null;
  metaLastSavedTime: string | null;


  // annotations
  currentStem: string | null;
  taxonomyClasses: TaxonomyClass[];
  taxonomyAttributes: TaxonomyAttribute[];
  classOrder: string[];
  attributeOrder: string[];
  hiddenClasses: string[];
  annotations: Annotation[];
  hiddenAnnotations: string[];
  activeAnnotationId: string | null;
  selectedAnnotationIds: string[];
  pendingAnnotationFocus: { stem: string; index: number } | null;
  isAnnotationDirty: boolean;
  dirtyAnnotationStems: string[];
  isAIPanelOpen: boolean;
  aiPrompts: { x: number, y: number, label: number }[]; 
  statsCacheValid: boolean;

  // setting
  theme: 'dark' | 'light';
  language: 'en' | 'zh';
  editorSettings: EditorSettings;
  shortcutsSettings: Record<string, ShortcutSetting>;
  aiSettings: {
      model: string;
      modelPath: string;
      classFilePath: string;
      confidence: number;
      isConfigured: boolean;
      inferenceSize: number;
      outputType: 'polygon' | 'bbox',
      filterThreshold: number,
    };
  trackIdReIDSettings: {
      modelPath: string;
      minSimilarity: number;
      locationWeight: number;
      sameLabelOnly: boolean;
      batchSize: number;
    };
  // VLM API settings.  Only non-secret metadata is persisted; the API key
  // stays in the backend process and is represented here by hasApiKey.
  vlmSettings: {
      baseUrl: string;
      model: string;
      hasApiKey: boolean;
      isConfigured: boolean;
      timeout: number;
      temperature: number;
      maxTokens: number;
    };
  
  // view align
  completedViews: string[];
  savedAlignments: SavedAlignment[];

  // display
  viewport: {zoom: number;panX: number;panY: number;};
  activeModule: ActiveModule;
  tempViewSettings: Record<string, any>;

  // project function
  setProjectName: (name: string) => void;
  setProjectMetaPath: (path: string | null) => void;
  setProjectMetadata: (data: FolderMetadata[]) => void;
  loadProjectMeta: (meta: ProjectMetaContract) => void; 
  resetProject: () => void;
  addFolder: (folder: FolderData) => void;
  updateFolder: (id: string, data: Partial<FolderData>) => void;
  removeFolder: (id: string) => void;
  clearFolders: () => void;
  addView: (view: ViewConfig) => void;
  updateView: (id: string, data: Partial<ViewConfig>) => void;
  removeView: (id: string) => void;
  clearViews: () => void;
  setWorkspacePath: (path: string | null) => void;
  setTaxonomyLabelSource: (path: string) => void;
  setSceneGroupQuery: (query: QueryGroup, sources: string[], matchMode?: SceneGroupMatchMode) => void;
  clearSceneGroupQuery: () => void;
  setStems: (stems: string[]) => void;
  updateStemMetadata: (stem: string, data: Partial<StemMetadata>) => void;
  setSceneGroups: (groups: Record<string, Record<string, string>>) => void;
  setAnnotationLastSavedTime: (time: string | null) => void;
  setMetaLastSavedTime: (time: string | null) => void;
  
  // annotation function
  setCurrentStem: (stem: string | null) => void;
  addTaxonomyClass: (cls: TaxonomyClass) => void;
  updateTaxonomyClass: (id: string, updates: Partial<TaxonomyClass>) => void;
  deleteTaxonomyClass: (id: string, deleteAnnotations: boolean) => void;
  mergeTaxonomyClasses: (sourceIds: string[], targetId: string) => void;
  mergeTaxonomyClassesWithAttributes: (merges: {
    old_name: string;
    new_name: string;
    attributes: Record<string, string>;
  }[]) => void;
  addTaxonomyAttribute: (attr: TaxonomyAttribute) => void;
  upsertTaxonomyAttributes: (attrs: Array<Partial<TaxonomyAttribute> & { name: string }>) => void;
  replaceTaxonomyAttributes: (attrs: Array<Partial<TaxonomyAttribute> & { name: string }>) => void;
  updateTaxonomyAttribute: (id: string, updates: Partial<TaxonomyAttribute>) => void;
  deleteTaxonomyAttribute: (id: string) => void;
  setClassOrder: (order: string[]) => void;
  setAttributeOrder: (order: string[]) => void;
  setHiddenClasses: (classes: string[]) => void;
  toggleClassVisibility: (className: string) => void;
  toggleAnnotationVisibility: (id: string) => void;
  addAnnotation: (annotation: Annotation) => void;
  updateAnnotation: (id: string, data: Partial<Annotation>) => void;
  removeAnnotation: (id: string) => void;
  setActiveAnnotationId: (id: string | null) => void;
  setSelectedAnnotationIds: (ids: string[]) => void;
  setPendingAnnotationFocus: (request: { stem: string; index: number } | null) => void;
  markAnnotationDirty: (stem?: string) => void;
  clearAnnotationDirty: (stem?: string) => void;
  setAIPanelOpen: (open: boolean) => void;
  setAiPrompts: (ptspts: { x: number, y: number, label: number }[]) => void;
  setStatsCacheValid: (valid: boolean) => void;

  // view align function
  setCompletedViews: (views: string[]) => void;
  addSavedAlignment: (preset: SavedAlignment) => void;
  removeSavedAlignment: (id: string) => void;

  // setting function
  setTheme: (theme: 'dark' | 'light') => void;
  setLanguage: (lang: 'en' | 'zh') => void;
  updateEditorSettings: (settings: Partial<EditorSettings>) => void;
  updateShortcutSettings: (tool: string, settings: ShortcutSetting) => void;
  resetShortcutSettings: () => void;
  setAISettings: (settings: Partial<AppState['aiSettings']>) => void;
  setTrackIdReIDSettings: (settings: Partial<AppState['trackIdReIDSettings']>) => void;
  setVLMSettings: (settings: Partial<AppState['vlmSettings']>) => void;

  // display function
  setViewport: (zoom: number, panX: number, panY: number) => void;
  setActiveModule: (module: ActiveModule) => void;
  setTempViewSettings: (stem: string, viewId: string, settings: any) => void;
  applyViewSettingsToAll: (stem: string, viewId: string) => void;
}

export const useStore = create<AppState>()(
  persist(
    (set) => ({
      // project
      projectName: 'multianno project',
      projectMetaPath: null,
      projectMetadata: [],
      folders: [],
      views: [],
      workspacePath: null,
      taxonomyLabelSource: '',
      labelFolders: [],
      sceneGroupQuery: EMPTY_SCENE_GROUP_QUERY,
      sceneGroupQuerySources: [],
      sceneGroupQueryMatchMode: 'any',
      stems: [],
      stemMetadata: {}, 
      sceneGroups: {},
      annotationLastSavedTime: null,
      metaLastSavedTime: null,
      
      // annotations
      currentStem: null,
      taxonomyClasses: [],
      taxonomyAttributes: [],
      hiddenClasses: [],
      classOrder: [],
      attributeOrder: [],
      annotations: [],
      hiddenAnnotations: [],
      activeAnnotationId: null,
      selectedAnnotationIds: [],
      pendingAnnotationFocus: null,
      isAnnotationDirty: false,
      dirtyAnnotationStems: [],
      isAIPanelOpen: false,
      aiPrompts: [],
      statsCacheValid: false,

      // setting
      theme: 'dark', 
      language: 'en',
      editorSettings: { 
        showCrosshair: true, 
        showPixelValue: true, 
        showLongCrosshair: false,
        continuousDrawing: false, 
        showToolLabels: false, 
        showGroupId: false,
        showTrackId: false,
        fillAnnotationShapes: true,
        att_show: false,
        att_hide_no: true,
        att_avoid_shape: false,
        drawingObjectEditorTemplate: 'standard',
        drawingObjectEditorVisibleFields: [...DRAWING_OBJECT_EDITOR_FIELDS],
        maxViews: 9,
        gridLayout: { rows: 0, cols: 0 },
      },
      shortcutsSettings:DEFAULT_SHORTCUTS_SETTINGS,
      aiSettings: {
        model: AI_ENV_DEFAULTS.model,
        modelPath: AI_ENV_DEFAULTS.modelPath,
        classFilePath: AI_ENV_DEFAULTS.classFilePath,
        confidence: 0.25,
        isConfigured: Boolean(AI_ENV_DEFAULTS.modelPath),
        inferenceSize: 644,
        outputType: 'polygon',
        filterThreshold: 1
      },
      trackIdReIDSettings: {
        modelPath: '',
        minSimilarity: 0.5,
        locationWeight: 0.2,
        sameLabelOnly: true,
        batchSize: 8,
      },
      vlmSettings: {
        baseUrl: VLM_ENV_DEFAULTS.baseUrl,
        model: VLM_ENV_DEFAULTS.model,
        hasApiKey: false,
        isConfigured: false,
        timeout: 90,
        temperature: 0.1,
        maxTokens: 1024,
      },
      
      // view align
      completedViews: [],
      savedAlignments: [],

      // display
      viewport: { zoom: 1, panX: 0, panY: 0 },
      activeModule: 'workspace', 
      tempViewSettings: {},

      // project function
      setProjectName: (name) => set({ projectName: name }),
      setProjectMetaPath: (path) => set({ projectMetaPath: path }),
      setProjectMetadata: (data) => set({ projectMetadata: data }),
      loadProjectMeta: (meta) => {
        if (!Array.isArray(meta?.images) || !Array.isArray(meta?.labels) || !Array.isArray(meta?.views)) {
          throw new Error('Unsupported project format: MultiAnno 4.0 requires schema v3 (images / labels / views).');
        }
        const loadedStems = meta.sceneGroups
          ? Object.keys(meta.sceneGroups).sort(naturalStringCompare)
          : [];
        const loadedTaxonomyClasses = (meta.taxonomyClasses || []).filter((c: any, i: number, arr: any[]) => {
          const key = (c.name || '').trim().toLowerCase();
          return arr.findIndex((x: any) => (x.name || '').trim().toLowerCase() === key) === i;
        });
        const loadedClassIds = loadedTaxonomyClasses.map((c: any) => c.id);
        const savedClassOrder = Array.isArray(meta.classOrder) ? meta.classOrder : [];
        const restoredClassOrder = [
          ...savedClassOrder.filter((id: string) => loadedClassIds.includes(id)),
          ...loadedClassIds.filter((id: string) => !savedClassOrder.includes(id)),
        ];
        const labelPathById = new Map((meta.labels || []).map((label) => [String(label.id), label.path] as const));
        const workspaceKey = normalizeWorkspacePath(meta.workspacePath || '');
        const loadedViews = (meta.views || []).map(v => {
          const editId = v.editLabelSourceId ?? null;
          let labelSource: string;
          if (editId === 'none') {
            labelSource = 'none';
          } else if (editId === 'workspace' || editId === null) {
            // Legacy v3 drafts stored the main workspace as "no label id".
            labelSource = 'workspace';
          } else {
            const sourcePath = labelPathById.get(String(editId)) ?? labelPathById.get(String(v.labelSourceIds?.[0] ?? ''));
            // A label set that points at the main workspace is the editable workspace,
            // not an external read-only reference.
            labelSource = sourcePath && workspaceKey && normalizeWorkspacePath(sourcePath) === workspaceKey
              ? 'workspace'
              : sourcePath || 'workspace';
          }
          return normalizeViewCrop({
            id: v.id,
            labelSource,
            folderId: String(v.imageId),
            bands: v.bands,
            isMain: v.isMain,
            opacity: 1,
            colormap: (v.bands.length === 1 && v.renderMode !== 'rgb' ? (v.renderMode || 'gray') : 'gray') as any,
            transform: v.transform,
            crop: v.crop,
            settings: v.settings || { brightness: 1, contrast: 1, saturation: 1, minMax: [0, 100],
              gamma: 1.0, enhancementMode: 'manual', spatialFilter: 'none', invert: false,
              binarize: { enabled: false, threshold: 128 }
             },
          });
        });
        const loadedLabelFolders = uniqueWorkspacePaths((meta.labels || []).map(label => label.path));
        const viewLabelFolders = loadedViews
          .map(view => view.labelSource)
          .filter((source): source is string => isExplicitLabelFolderSource(source));
        const mainViewLabelFolder = loadedViews.find(view => view.isMain && isExplicitLabelFolderSource(view.labelSource))?.labelSource;
        const normalizedLabelFolders = uniqueWorkspacePaths([
          ...loadedLabelFolders,
          ...viewLabelFolders,
          // The Main Workspace is itself a label set and must be selectable.
          ...(meta.workspacePath ? [meta.workspacePath] : []),
        ]);

        set({
          projectName: meta.projectName || 'Untitled Project',
          // The main workspace is the editable label set; reference label folders are read-only.
          workspacePath: meta.workspacePath || meta.activeWorkspacePath || mainViewLabelFolder || null,
          taxonomyLabelSource: '',
          sceneGroupQuery: EMPTY_SCENE_GROUP_QUERY,
          sceneGroupQuerySources: [],
          sceneGroupQueryMatchMode: 'any',
          sceneGroups: meta.sceneGroups || {},
          taxonomyClasses: loadedTaxonomyClasses,
          classOrder: restoredClassOrder,
          taxonomyAttributes: meta.taxonomyAttributes || [],
          attributeOrder: (meta.taxonomyAttributes || []).map((a: any) => a.id),

          folders: (meta.images || []).map(image => {
            const imageMeta = (image.imageMeta || {}) as { width?: unknown; height?: unknown; bands?: unknown; dataType?: string };
            const toNumber = (value: unknown) => (
              value === 'Unknown' || value === undefined || value === null ? 0 : Number(value)
            );
            return {
              id: String(image.id),
              path: image.path,
              suffix: image.suffix || '',
              extension: image.extension || '',
              rawProfile: image.rawProfile,
              files: [],
              metadata: {
                height: toNumber(imageMeta.height),
                width: toNumber(imageMeta.width),
                bands: toNumber(imageMeta.bands),
                fileType: imageMeta.dataType || 'uint8',
                dataType: imageMeta.dataType || 'uint8',
                sceneGroupsLoaded: image.filesInSceneGroups || 0,
                sceneGroupsSkipped: image.filesSkipped || 0,
              },
            };
          }),

          views: loadedViews,

          labelFolders: normalizedLabelFolders,
          // 🌟 2. 将计算好的 stems 放入内存，唤醒左侧文件树
          stems: loadedStems,

          // 🌟 3. 自动选中第一张图，唤醒主绘图区
          currentStem: loadedStems.length > 0 ? loadedStems[0] : null,

          annotations: [],
          selectedAnnotationIds: [],
          pendingAnnotationFocus: null,
          isAnnotationDirty: false,
          dirtyAnnotationStems: [],
          stemMetadata: {},
          completedViews: [],
        });
      },
      resetProject: () => set({
        projectMetaPath: null, // 🌟 重置时清空路径
        projectName: 'Untitled Project',
        folders: [],
        views: [],              // 必须清空视图
        workspacePath: null,
        taxonomyLabelSource: '',
        sceneGroupQuery: EMPTY_SCENE_GROUP_QUERY,
        sceneGroupQuerySources: [],
        sceneGroupQueryMatchMode: 'any',
        labelFolders: [],
        stems: [],
        currentStem: null,      // 类型必须是 null 而不是 ''
        annotations: [],
        isAnnotationDirty: false,
        dirtyAnnotationStems: [],
        taxonomyClasses: [],    
        taxonomyAttributes: [],
        stemMetadata: {},
        projectMetadata: [],    // 类型必须是 []
        sceneGroups: {},        // 类型必须是 {}
        completedViews: [],
        activeAnnotationId: null,
        selectedAnnotationIds: [],
        pendingAnnotationFocus: null,
      }),
      addFolder: (folder) => set((state) => ({ folders: [...state.folders, folder] })),
      updateFolder: (id, data) => set((state) => ({folders: state.folders.map(f => f.id === id ? { ...f, ...data } : f)})),
      removeFolder: (id) => set((state) => ({ folders: state.folders.filter(f => f.id !== id) })),
      clearFolders: () => set({ folders: [] }),
      addView: (newView) => set((state) => {
        const maxViews = state.editorSettings.maxViews || 9;
        if (state.views.length >= maxViews) {
          console.warn(`View limit reached: Cannot exceed ${maxViews} views.`);
          return state;
        }

        return {
          views: [...state.views, normalizeViewCrop({ 
            ...newView, 
            settings: { brightness: 1, contrast: 1, saturation: 1, minMax: [0, 100] } 
          })]
        };
      }),
      setViews: (importedViews) => set((state) => {
        const nextViews = importedViews.slice(0, 9).map(normalizeViewCrop);
        const mainViewLabelFolder = nextViews.find(view => view.isMain && isExplicitLabelFolderSource(view.labelSource))?.labelSource;
        const viewLabelFolders = nextViews
          .map(view => view.labelSource)
          .filter((source): source is string => isExplicitLabelFolderSource(source));
        const nextLabelFolders = uniqueWorkspacePaths([...state.labelFolders, ...viewLabelFolders]);
        if (importedViews.length > 9) {
          console.warn("Imported project has too many views, truncating to 9.");
          return {
            views: nextViews,
            labelFolders: nextLabelFolders,
            workspacePath: mainViewLabelFolder || state.workspacePath,
          }; // 强行截断只保留前 9 个
        }
        return {
          views: nextViews,
          labelFolders: nextLabelFolders,
          workspacePath: mainViewLabelFolder || state.workspacePath,
        };
      }),
      updateView: (id, data) => set((state) => {
        const nextViews = state.views.map(v => v.id === id ? normalizeViewCrop({ ...v, ...data }) : v);
        const updatedView = nextViews.find(view => view.id === id);
        const mainViewLabelFolder = updatedView?.isMain && isExplicitLabelFolderSource(updatedView.labelSource)
          ? updatedView.labelSource
          : undefined;
        const viewLabelFolders = nextViews
          .map(view => view.labelSource)
          .filter((source): source is string => isExplicitLabelFolderSource(source));
        return {
          views: nextViews,
          labelFolders: uniqueWorkspacePaths([...state.labelFolders, ...viewLabelFolders]),
          ...(mainViewLabelFolder ? { workspacePath: mainViewLabelFolder } : {}),
        };
      }),
      removeView: (id) => set((state) => ({ views: state.views.filter(v => v.id !== id) })),
      clearViews: () => set({ views: [] }),
      setWorkspacePath: (path: string | null) => set({ workspacePath: path }),
      setTaxonomyLabelSource: (path) => set({ taxonomyLabelSource: path }),
      setSceneGroupQuery: (query, sources, matchMode = 'any') => set({
        sceneGroupQuery: query,
        sceneGroupQuerySources: sources,
        sceneGroupQueryMatchMode: matchMode,
      }),
      clearSceneGroupQuery: () => set({
        sceneGroupQuery: EMPTY_SCENE_GROUP_QUERY,
        sceneGroupQuerySources: [],
        sceneGroupQueryMatchMode: 'any',
      }),
      setStems: (stems) => set({ stems: [...stems].sort(naturalStringCompare) }),
      updateStemMetadata: (stem, data) => set((state) => ({
        stemMetadata: {
          ...state.stemMetadata,
          [stem]: {
            ...({ tags: [], text: '', flags: {} }), // 默认值兜底
            ...(state.stemMetadata[stem] || {}),
            ...data
          }
        }
      })),
      setSceneGroups: (groups) => set({ sceneGroups: groups }),
      setAnnotationLastSavedTime: (time) => set({ annotationLastSavedTime: time }),
      setMetaLastSavedTime: (time) => set({ metaLastSavedTime: time }),

      // annotation function
      // setCurrentStem: (stem) => set({ currentStem: stem }),
      setCurrentStem: (stem) => {
        set((state) => ({
          currentStem: stem,
          // A pending preview jump is valid only for its target scene.
          // Navigating elsewhere manually cancels the one-shot request.
          pendingAnnotationFocus: state.pendingAnnotationFocus?.stem === stem
            ? state.pendingAnnotationFocus
            : null,
        }));
      },
      addTaxonomyClass: (cls) => set((state) => {
        // 检查是否已经存在相同 ID 或者相同名字（忽略大小写）的类别
        const isExist = state.taxonomyClasses.some(
          (c) => c.id === cls.id || c.name.trim().toLowerCase() === cls.name.trim().toLowerCase()
        );
        
        // 如果已经存在，直接返回原状态，坚决不重复添加！
        if (isExist) {
          return state; 
        }

        // 只有不存在时，才允许写入
        return { 
          taxonomyClasses: [...state.taxonomyClasses, cls], 
          classOrder: [...state.classOrder, cls.id]};
      }),
      updateTaxonomyClass: (id, updates) => set((state) => {
        const oldClass = state.taxonomyClasses.find(c => c.id === id);
        const newClasses = state.taxonomyClasses.map(c => c.id === id ? { ...c, ...updates } : c);
        
        let newAnnotations = state.annotations;
        if (oldClass && updates.name && oldClass.name !== updates.name) {
          newAnnotations = state.annotations.map(a => 
            a.label === oldClass.name ? { ...a, label: updates.name as string } : a
          );
        }
        const changedStems = oldClass && updates.name && oldClass.name !== updates.name
          ? state.annotations.filter((annotation) => annotation.label === oldClass.name).map((annotation) => annotation.stem)
          : [];
        const dirtyAnnotationStems = mergeDirtyAnnotationStems(state.dirtyAnnotationStems, changedStems);
        return {
          taxonomyClasses: newClasses,
          annotations: newAnnotations,
          ...(changedStems.length > 0
            ? { isAnnotationDirty: true, dirtyAnnotationStems }
            : {}),
        };
      }),
      deleteTaxonomyClass: (id, deleteAnnotations) => set((state) => {
        const classToDelete = state.taxonomyClasses.find(c => c.id === id);
        if (!classToDelete) return state;

        const newClasses = state.taxonomyClasses.filter(c => c.id !== id);
        let newAnnotations = state.annotations;

        if (deleteAnnotations) {
          newAnnotations = state.annotations.filter(a => a.label !== classToDelete.name);
        } else {
          newAnnotations = state.annotations.map(a => 
            a.label === classToDelete.name ? { ...a, label: 'background' } : a
          );
        }
        const changedStems = state.annotations
          .filter((annotation) => annotation.label === classToDelete.name)
          .map((annotation) => annotation.stem);
        return { 
          taxonomyClasses: newClasses, 
          annotations: newAnnotations,
          classOrder: state.classOrder.filter(cid => cid !== id),
          ...(changedStems.length > 0
            ? {
                isAnnotationDirty: true,
                dirtyAnnotationStems: mergeDirtyAnnotationStems(state.dirtyAnnotationStems, changedStems),
              }
            : {}),
        };
      }),
      mergeTaxonomyClasses: (sourceNames, targetName) => set((state) => {
        const newClasses = state.taxonomyClasses.filter(c => !sourceNames.includes(c.name));
        const newAnnotations = state.annotations.map(a => 
          sourceNames.includes(a.label) ? { ...a, label: targetName } : a
        );
        const deletedIds = state.taxonomyClasses
        .filter(c => sourceNames.includes(c.name))
        .map(c => c.id);
        const changedStems = state.annotations
          .filter((annotation) => sourceNames.includes(annotation.label))
          .map((annotation) => annotation.stem);
        return { 
          taxonomyClasses: newClasses, 
          annotations: newAnnotations,
          classOrder: state.classOrder.filter(cid => !deletedIds.includes(cid)),
          ...(changedStems.length > 0
            ? {
                isAnnotationDirty: true,
                dirtyAnnotationStems: mergeDirtyAnnotationStems(state.dirtyAnnotationStems, changedStems),
              }
            : {}),
        };
      }),
      mergeTaxonomyClassesWithAttributes: (
        merges: {
          old_name: string;
          new_name: string;
          attributes: Record<string, string>;
        }[]
      ) => set((state) => {
        const oldNames = merges.map(m => m.old_name);
        
        const newAnnotations = state.annotations.map(a => {
          const match = merges.find(m => m.old_name === a.label);
          if (match) {
            return {
              ...a,
              label: match.new_name,
              attributes: {
                ...a.attributes,
                ...match.attributes,
              },
            };
          }
          return a;
        });
        
        const newClassNames = merges.map(m => m.new_name);

        const classesToRemove = state.taxonomyClasses.filter(
          c => oldNames.includes(c.name) && !newClassNames.includes(c.name)
        );
        const newClasses = state.taxonomyClasses.filter(
          c => !classesToRemove.find(rc => rc.id === c.id)
        );
        
        const changedStems = state.annotations
          .filter((annotation) => oldNames.includes(annotation.label))
          .map((annotation) => annotation.stem);
        return {
          annotations: newAnnotations,
          taxonomyClasses: newClasses,
          classOrder: state.classOrder.filter(
            id => !classesToRemove.find(c => c.id === id)
          ),
          ...(changedStems.length > 0
            ? {
                isAnnotationDirty: true,
                dirtyAnnotationStems: mergeDirtyAnnotationStems(state.dirtyAnnotationStems, changedStems),
              }
            : {}),
        };
      }),
      addTaxonomyAttribute: (attr) => set((state) => ({ 
        taxonomyAttributes: [...state.taxonomyAttributes, attr], 
        attributeOrder: [...state.attributeOrder, attr.id] 
      })),
      upsertTaxonomyAttributes: (attrs) => set((state) => {
        if (!Array.isArray(attrs) || attrs.length === 0) return state;

        const nextAttributes = [...state.taxonomyAttributes];
        const nextOrder = [...state.attributeOrder];

        attrs.forEach((incoming, index) => {
          const name = String(incoming.name || '').trim();
          if (!name) return;

          const options = Array.from(new Set(
            (Array.isArray(incoming.options) ? incoming.options : [])
              .map((option) => String(option).trim())
              .filter(Boolean)
          ));
          const existingIndex = nextAttributes.findIndex((attribute) =>
            String(attribute.name || '').trim().toLowerCase() === name.toLowerCase()
          );

          if (existingIndex >= 0) {
            const existing = nextAttributes[existingIndex];
            const mergedOptions = options.length > 0 ? options : existing.options;
            const defaultValue = incoming.defaultValue !== undefined
              ? String(incoming.defaultValue)
              : existing.defaultValue !== undefined
                ? String(existing.defaultValue)
                : mergedOptions?.[0] || '';

            nextAttributes[existingIndex] = {
              ...existing,
              type: incoming.type || existing.type || 'select',
              options: mergedOptions,
              defaultValue,
              applyToAll: incoming.applyToAll ?? existing.applyToAll ?? true,
            };
            if (existing.id && !nextOrder.includes(existing.id)) nextOrder.push(existing.id);
            return;
          }

          const id = String(incoming.id || `attr-import-${Date.now()}-${index}`);
          nextAttributes.push({
            id,
            name,
            type: incoming.type || 'select',
            options,
            defaultValue: incoming.defaultValue !== undefined
              ? String(incoming.defaultValue)
              : options[0] || '',
            applyToAll: incoming.applyToAll ?? true,
          });
          if (!nextOrder.includes(id)) nextOrder.push(id);
        });

        return {
          taxonomyAttributes: nextAttributes,
          attributeOrder: nextOrder,
        };
      }),
      replaceTaxonomyAttributes: (attrs) => set((state) => {
        if (!Array.isArray(attrs)) return state;

        const existingByName = new Map(
          state.taxonomyAttributes.map((attribute) => [
            String(attribute.name || '').trim().toLowerCase(),
            attribute,
          ]),
        );
        const importIdPrefix = `attr-mirror-${Date.now()}`;
        const nextAttributes: TaxonomyAttribute[] = [];

        attrs.forEach((incoming, index) => {
          const name = String(incoming.name || '').trim();
          if (!name || nextAttributes.some((attribute) => attribute.name.toLowerCase() === name.toLowerCase())) {
            return;
          }

          const options = Array.from(new Set(
            (Array.isArray(incoming.options) ? incoming.options : [])
              .map((option) => String(option).trim())
              .filter(Boolean),
          ));
          const existing = existingByName.get(name.toLowerCase());
          const defaultValue = incoming.defaultValue !== undefined
            ? String(incoming.defaultValue)
            : existing?.defaultValue !== undefined
              ? String(existing.defaultValue)
              : options[0] || '';

          nextAttributes.push({
            id: String(incoming.id || existing?.id || `${importIdPrefix}-${index}`),
            name,
            type: incoming.type || existing?.type || 'select',
            options,
            defaultValue,
            applyToAll: incoming.applyToAll ?? existing?.applyToAll ?? true,
          });
        });

        return {
          taxonomyAttributes: nextAttributes,
          attributeOrder: nextAttributes.map((attribute) => attribute.id),
        };
      }),
      updateTaxonomyAttribute: (id, updates) => set((state) => ({ 
        taxonomyAttributes: state.taxonomyAttributes.map(a => a.id === id ? { ...a, ...updates } : a) 
      })),
      deleteTaxonomyAttribute: (id) => set((state) => {
        const attrToDelete = state.taxonomyAttributes.find(a => a.id === id);
        const newAttrs = state.taxonomyAttributes.filter(a => a.id !== id);
        if (!attrToDelete) return { taxonomyAttributes: newAttrs };

        const newAnnotations = state.annotations.map(a => {
          const newAttributes = { ...a.attributes };
          delete newAttributes[attrToDelete.name];
          return { ...a, attributes: newAttributes };
        });
        const changedStems = state.annotations
          .filter((annotation) => Object.prototype.hasOwnProperty.call(annotation.attributes || {}, attrToDelete.name))
          .map((annotation) => annotation.stem);
        return { 
          taxonomyAttributes: newAttrs, 
          annotations: newAnnotations,
          attributeOrder: state.attributeOrder.filter(aid => aid !== id),
          ...(changedStems.length > 0
            ? {
                isAnnotationDirty: true,
                dirtyAnnotationStems: mergeDirtyAnnotationStems(state.dirtyAnnotationStems, changedStems),
              }
            : {}),
        };
      }),
      setClassOrder: (order) => set({ classOrder: order }),
      setAttributeOrder: (order) => set({ attributeOrder: order }),
      setHiddenClasses: (classes) => set({ hiddenClasses: classes }),
      toggleClassVisibility: (className) => set((state) => ({
        hiddenClasses: state.hiddenClasses.includes(className)
          ? state.hiddenClasses.filter(c => c !== className)
          : [...state.hiddenClasses, className]
      })),
      toggleAnnotationVisibility: (id) => set((state) => ({
        hiddenAnnotations: state.hiddenAnnotations.includes(id)
          ? state.hiddenAnnotations.filter((aId) => aId !== id)
          : [...state.hiddenAnnotations, id]
      })),
      addAnnotation: (annotation) => set((state) => {
        const [normalizedAnnotation] = ensureUniqueAnnotationIds(
          [annotation],
          state.annotations.map((existing) => existing.id),
        );
        return {
          annotations: [...state.annotations, normalizedAnnotation],
          isAnnotationDirty: true,
          dirtyAnnotationStems: mergeDirtyAnnotationStems(state.dirtyAnnotationStems, [normalizedAnnotation.stem]),
        };
      }),
      updateAnnotation: (id, data) => set((state) => {
        const target = state.annotations.find((annotation) => annotation.id === id);
        // Shape identity is immutable. Geometry and metadata may change, but
        // an edit must never silently replace the ID used by future tracks.
        return {
          annotations: state.annotations.map(a => a.id === id ? { ...a, ...data, id: a.id } : a),
          isAnnotationDirty: true,
          dirtyAnnotationStems: target
            ? mergeDirtyAnnotationStems(state.dirtyAnnotationStems, [target.stem])
            : state.dirtyAnnotationStems,
        };
      }),
      removeAnnotation: (id) => set((state) => {
        const target = state.annotations.find((annotation) => annotation.id === id);
        return {
          annotations: state.annotations.filter(a => a.id !== id),
          selectedAnnotationIds: state.selectedAnnotationIds.filter((selectedId) => selectedId !== id),
          isAnnotationDirty: true,
          dirtyAnnotationStems: target
            ? mergeDirtyAnnotationStems(state.dirtyAnnotationStems, [target.stem])
            : state.dirtyAnnotationStems,
        };
      }),
      setActiveAnnotationId: (id) => set({ activeAnnotationId: id }),
      setSelectedAnnotationIds: (ids) => set({
        selectedAnnotationIds: Array.from(new Set(ids.map(String))),
      }),
      setPendingAnnotationFocus: (request) => set({ pendingAnnotationFocus: request }),
      markAnnotationDirty: (stem) => set((state) => {
        const targetStem = stem || state.currentStem;
        return {
          isAnnotationDirty: true,
          dirtyAnnotationStems: targetStem
            ? mergeDirtyAnnotationStems(state.dirtyAnnotationStems, [targetStem])
            : state.dirtyAnnotationStems,
        };
      }),
      clearAnnotationDirty: (stem) => set((state) => {
        if (!stem) return { isAnnotationDirty: false, dirtyAnnotationStems: [] };
        const dirtyAnnotationStems = state.dirtyAnnotationStems.filter((dirtyStem) => dirtyStem !== stem);
        return {
          dirtyAnnotationStems,
          isAnnotationDirty: dirtyAnnotationStems.length > 0,
        };
      }),
      setAIPanelOpen: (open) => set({ isAIPanelOpen: open }),
      setAiPrompts: (ptspts) => set({ aiPrompts: ptspts }),

      // view align function
      setCompletedViews: (views) => set({ completedViews: views }),
      addSavedAlignment: (newAlignment) => set((state) => {
        const filteredAlignments = state.savedAlignments.filter(a => {
          const isSameCrop = 
            a.crop.t === newAlignment.crop.t && 
            a.crop.r === newAlignment.crop.r && 
            a.crop.b === newAlignment.crop.b && 
            a.crop.l === newAlignment.crop.l;
          const isSameTransform = 
            a.transform.scaleX === newAlignment.transform.scaleX && 
            a.transform.scaleY === newAlignment.transform.scaleY && 
            a.transform.offsetX === newAlignment.transform.offsetX && 
            a.transform.offsetY === newAlignment.transform.offsetY;
          return !(isSameCrop && isSameTransform);
        });
        return { savedAlignments: [newAlignment, ...filteredAlignments] };
      }),
      removeSavedAlignment: (id) => set((state) => ({savedAlignments: state.savedAlignments.filter(a => a.id !== id)})),
      setStatsCacheValid: (valid) => set({ statsCacheValid: valid }),

      // setting function
      setTheme: (theme) => set({ theme }),
      setLanguage: (lang) => set({ language: lang }),
      updateEditorSettings: (newSettings) => set((state) => {
        const editorSettings = { ...state.editorSettings, ...newSettings };
        if (newSettings.showGroupId === true) editorSettings.showTrackId = false;
        if (newSettings.showTrackId === true) editorSettings.showGroupId = false;
        return { editorSettings };
      }),
      updateShortcutSettings: (tool, settings) => set((state) => ({ 
        shortcutsSettings: { ...state.shortcutsSettings, [tool]: settings } 
      })),
      resetShortcutSettings: () => set({ shortcutsSettings: DEFAULT_SHORTCUTS_SETTINGS }),
      setAISettings: (newSettings) => set((state) => ({
        aiSettings: { ...state.aiSettings, ...newSettings }
      })),
      setTrackIdReIDSettings: (newSettings) => set((state) => ({
        trackIdReIDSettings: { ...state.trackIdReIDSettings, ...newSettings }
      })),
      setVLMSettings: (newSettings) => set((state) => ({
        vlmSettings: { ...state.vlmSettings, ...newSettings }
      })),

      // display function
      setViewport: (zoom, panX, panY) => set({ viewport: { zoom, panX, panY } }),
      setActiveModule: (module) => set({ activeModule: module }),
      setTempViewSettings: (stem, viewId, settings) => set((state) => ({
        tempViewSettings: { ...state.tempViewSettings, [`${stem}_${viewId}`]: settings }
      })),
      applyViewSettingsToAll: (stem, viewId) => set((state) => {
        const temp = state.tempViewSettings[`${stem}_${viewId}`];
        if (!temp) return state;
        return {
          views: state.views.map(v => v.id === viewId ? { ...v, settings: { ...(v.settings || {}), ...temp } } : v),
          // 应用后可以选择清理暂态，也可以保留，这里保留让 UI 不会闪烁
        };
      }),
    }),
    {
      name: 'multiAnno_workspace_state', 
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        projectName: state.projectName,
        projectMetaPath: state.projectMetaPath,
        projectMetadata: state.projectMetadata,
        folders: state.folders,
        views: state.views,         
        workspacePath: state.workspacePath,
        labelFolders: state.labelFolders,
        stems: state.stems,
        sceneGroups: state.sceneGroups,
        annotationLastSavedTime: state.annotationLastSavedTime,
        metaLastSavedTime: state.metaLastSavedTime,
        
        currentStem: state.currentStem,
        taxonomyClasses: state.taxonomyClasses,
        taxonomyAttributes: state.taxonomyAttributes,
        classOrder: state.classOrder,
        attributeOrder: state.attributeOrder,
        annotations: state.annotations,
        activeAnnotationId: state.activeAnnotationId,
        isAIPanelOpen: state.isAIPanelOpen,
        aiPrompts: state.aiPrompts,

        theme: state.theme,
        language: state.language,
        editorSettings: state.editorSettings,
        shortcutsSettings: state.shortcutsSettings,
        aiSettings: state.aiSettings,
        trackIdReIDSettings: state.trackIdReIDSettings,
        vlmSettings: state.vlmSettings,
        hiddenClasses: state.hiddenClasses,
        hiddenAnnotations: state.hiddenAnnotations,
        
        completedViews: state.completedViews,
        savedAlignments: state.savedAlignments, 

        viewport: state.viewport,
        activeModule: state.activeModule,       
        tempViewSettings: state.tempViewSettings,
      }),
      // att_hide_no was introduced with a disabled default. Migrate existing
      // caches once so the new default also applies after a restart.
      version: 2,
      migrate: (persistedState) => {
        const persisted = (persistedState || {}) as Partial<AppState>;
        return {
          ...persisted,
          editorSettings: {
            ...(persisted.editorSettings || {}),
            att_hide_no: true,
          },
        };
      },
      // Keep newly added nested settings when restoring an older workspace
      // cache. Zustand's default merge is shallow, so an old editorSettings
      // object could otherwise replace the complete set of current defaults.
      merge: (persistedState, currentState) => {
        const persisted = (persistedState || {}) as Partial<AppState>;
        const persistedEditorSettings = (persisted.editorSettings || {}) as Partial<EditorSettings>;
        const persistedAISettings = (persisted.aiSettings || {}) as Partial<AppState['aiSettings']>;
        const persistedTrackIdReIDSettings = (persisted.trackIdReIDSettings || {}) as Partial<AppState['trackIdReIDSettings']>;
        const persistedShortcutSettings = persisted.shortcutsSettings || {};
        const mergedShortcutSettings: Record<string, ShortcutSetting> = {
          ...currentState.shortcutsSettings,
          ...persistedShortcutSettings,
        };
        Object.entries(currentState.shortcutsSettings).forEach(([tool, defaultSetting]) => {
          const persistedSetting = persistedShortcutSettings[tool];
          if (defaultSetting.secondary && persistedSetting && !persistedSetting.secondary) {
            mergedShortcutSettings[tool] = {
              ...defaultSetting,
              ...persistedSetting,
              secondary: defaultSetting.secondary,
            };
          }
        });
        const hasConfiguredAIEnv = Boolean(AI_ENV_DEFAULTS.modelPath);

        return {
          ...currentState,
          ...persisted,
          stems: Array.isArray(persisted.stems)
            ? [...persisted.stems].sort(naturalStringCompare)
            : currentState.stems,
          shortcutsSettings: mergedShortcutSettings,
          editorSettings: {
            ...currentState.editorSettings,
            ...persistedEditorSettings,
            gridLayout: {
              ...currentState.editorSettings.gridLayout,
              ...(persistedEditorSettings.gridLayout || {}),
            },
          },
          // A configured .env is the restart-time source of truth for the
          // model paths. Without this override, an older Zustand cache can
          // restore a stale path (for example an old workflow script) over
          // the current VITE_AI_MODEL_PATH value.
          aiSettings: {
            ...currentState.aiSettings,
            ...persistedAISettings,
            ...(hasConfiguredAIEnv
              ? {
                  model: AI_ENV_DEFAULTS.model,
                  modelPath: AI_ENV_DEFAULTS.modelPath,
                  classFilePath: AI_ENV_DEFAULTS.classFilePath,
                  isConfigured: true,
                }
              : {}),
          },
          trackIdReIDSettings: {
            ...currentState.trackIdReIDSettings,
            ...persistedTrackIdReIDSettings,
          },
        };
      },
    }
  )
);
