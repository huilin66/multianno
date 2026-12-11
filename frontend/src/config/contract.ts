// src/config/contract.ts
import { COLOR_MAPS } from './colors';
/**
 * 🌟 核心数据契约 (Project Meta Contract)
 * 定义了前端 Workspace 与 Python 后端交互的 project_meta.json 标准格式
 */

// 针对单个标注对象的结构定义
export interface AnnotationShape {
  id: string;
  label: string;
  text: string;
  points: number[][]; // 例如: [[x1, y1], [x2, y2], ...]
  group_id: number | null;
  track_id: string | number | null;
  shape_type: 'polygon' | 'bbox' | 'point' | 'line';
  flags: Record<string, boolean>;
  // 🌟 核心新增：灵活的属性字典与困难样本标记
  attributes: Record<string, string | number | boolean>;
  difficult: boolean;
  occluded: boolean;
  truncated?: boolean;
}
export interface SceneAnnotationJSON {
  version: string;
  flags: Record<string, boolean>;
  stem: string;
  // 🌟 1. 关联 project meta 的字段 (你可以存项目名称或 ID)
  projectName: string;
  // 🌟 5. 新增的描述字段
  imageDescription: string;
  // 🌟 2 & 3. 剥离了 imageData，将路径明确为主视图的文件名
  imageNameMain: string;
  // 🌟 4. 严格对应主视图的物理尺寸
  imageHeight: number;
  imageWidth: number;
  shapes: AnnotationShape[];
}

type ColormapNames = (typeof COLOR_MAPS)[number]['name'];

export interface ProjectImageEntry {
  id: number;
  path: string;
  suffix?: string;
  extension?: string;
  rawProfile?: Record<string, any>;
  filesInSceneGroups?: number;
  filesSkipped?: number;
  filesTotal?: number;
  imageMeta?: {
    width: number | string;
    height: number | string;
    bands: number | string;
    dataType?: string;
  };
}

export interface ProjectLabelEntry {
  id: string;
  name?: string;
  path: string;
  format?: string;
  suffix?: string;
  extension?: string;
  readOnly?: boolean;
}

export interface ProjectViewV3 {
  id: string;
  imageId: number | string;
  labelSourceIds: string[];
  /**
   * Label set this view edits:
   * - `'workspace'` — the project's main workspace (`workspacePath`)
   * - `'none'` — the view loads no labels and is not editable
   * - a `labels[].id` — an external label set (read-only reference)
   */
  editLabelSourceId: 'workspace' | 'none' | string | null;
  bands: number[];
  renderMode: 'rgb' | ColormapNames;
  isMain: boolean;
  transform: {
    scaleX: number;
    scaleY: number;
    offsetX: number;
    offsetY: number;
  };
  crop: { t: number; r: number; b: number; l: number };
  settings?: {
    brightness?: number;
    contrast?: number;
    saturation?: number;
    minMax?: [number, number];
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

/**
 * Canonical project meta contract (schema v3).
 *
 * Image folders live in `images`, label sources in `labels`, and views
 * reference them by stable ids. schema v2 documents are not supported.
 */
export interface ProjectMetaContract {
  schemaVersion: number;
  projectName: string;
  workspacePath: string;
  activeWorkspacePath?: string;
  images: ProjectImageEntry[];
  labels: ProjectLabelEntry[];
  sceneGroups?: Record<string, Record<string, string>>;
  taxonomyClasses?: {
    id: string;
    name: string;
    color: string;
    description?: string;
  }[];
  /** Stable class IDs in the user's preferred display/export order. */
  classOrder?: string[];
  taxonomyAttributes?: {
    id: string;
    name: string;
    type: 'boolean' | 'select' | 'text';
    options?: string[];
    defaultValue?: string;
    applyToAll: boolean;
  }[];
  views: ProjectViewV3[];
}
