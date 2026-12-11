// src/lib/projectUtils.ts
import { AppState, useStore, Annotation } from '../store/useStore';
import type { ProjectMetaContract } from '../config/contract';
import { getFileContent } from '../api/client';

export const readProjectJsonFile = (file: File): Promise<ProjectMetaContract> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const json = JSON.parse(e.target?.result as string);
        // 简单校验一下文件格式
        if (!Array.isArray(json.views) || !(Array.isArray(json.images) || Array.isArray(json.folders))) {
          throw new Error("Invalid project file format. Missing views or image folders.");
        }
        resolve(json as ProjectMetaContract);
      } catch (err) {
        reject(new Error("Failed to parse JSON file"));
      }
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsText(file);
  });
};

export function generateProjectMetaConfig(state: AppState): ProjectMetaContract {
  const { folders, views, taxonomyClasses, taxonomyAttributes, sceneGroups, classOrder } = state;
  const mainViewLabelSource = views.find(view => view.isMain)?.labelSource;
  const mainWorkspacePath = mainViewLabelSource && mainViewLabelSource !== 'workspace' && mainViewLabelSource !== 'none'
    ? mainViewLabelSource
    : state.workspacePath || '';
  const defaultCrop = { t: 0, r: 100, b: 100, l: 0 };
  const classIds = (taxonomyClasses || []).map((c) => c.id);
  const savedClassOrder = Array.isArray(classOrder) ? classOrder : [];
  const normalizedClassOrder = [
    ...savedClassOrder.filter((id) => classIds.includes(id)),
    ...classIds.filter((id) => !savedClassOrder.includes(id)),
  ];

  const normalizePathKey = (value: string) => value.trim().replace(/[\\/]+$/, '').toLowerCase();
  const labelPaths = Array.from(new Map(
    [
      ...state.labelFolders,
      ...views.map((view) => view.labelSource),
    ]
      .filter((path): path is string => Boolean(path) && path !== 'workspace' && path !== 'none')
      .map((path) => [normalizePathKey(path), path] as const),
  ).values());
  const labels = labelPaths.map((path, index) => ({
    id: `ls_${index + 1}`,
    name: path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path,
    path,
    format: 'multianno',
    suffix: '',
    extension: '.json',
    readOnly: normalizePathKey(path) !== normalizePathKey(mainWorkspacePath),
  }));
  const labelIdByPath = new Map(labels.map((label) => [normalizePathKey(label.path), label.id]));
  const images = folders.map((f, i) => ({
    id: i + 1,
    path: f.path,
    suffix: f.suffix || '',
    extension: f.extension || '',
    rawProfile: f.rawProfile,
    filesInSceneGroups: f.metadata?.sceneGroupsLoaded || 0,
    filesSkipped: f.metadata?.sceneGroupsSkipped || 0,
    filesTotal: f.files ? f.files.length : 0,
    imageMeta: {
      width: f.metadata?.width || 'Unknown',
      height: f.metadata?.height || 'Unknown',
      bands: f.metadata?.bands || 'Unknown',
      dataType: f.metadata?.fileType || 'uint8',
    },
  }));

  return {
        schemaVersion: 3,
        projectName: state.projectName || "Untitled Project",
        workspacePath: mainWorkspacePath,
        labelFolders: state.labelFolders,
        images,
        labels,
        sceneGroups: sceneGroups || {},
        taxonomyClasses: taxonomyClasses || [],
        classOrder: normalizedClassOrder,
        taxonomyAttributes: taxonomyAttributes || [],
        folders: folders.map((f, i) => ({
          Id: i + 1,
          path: f.path,
          suffix: f.suffix || "",
          extension: f.extension || 'png',
          rawProfile: f.rawProfile,
          "files in sceneGroups": f.metadata?.sceneGroupsLoaded || 0,
          "files Skipped": f.metadata?.sceneGroupsSkipped || 0,
          "files total": f.files ? f.files.length : 0,
          "image meta": {
            width: f.metadata?.width || 'Unknown',
            height: f.metadata?.height || 'Unknown',
            bands: f.metadata?.bands || 'Unknown',
            "data type": f.metadata?.fileType || 'uint8'
            }
        })),
        views: views.map((v, i) => {
          const fIndex = folders.findIndex(f => f.id === v.folderId);
          const rawTransform = (v.transform || {}) as typeof v.transform & { crop?: typeof v.crop };
          const { crop: legacyCrop, ...transform } = rawTransform;
          const scaleX = transform.scaleX ?? 1;
          const labelId = v.labelSource
            ? labelIdByPath.get(normalizePathKey(v.labelSource)) ?? null
            : null;
          return {
            id: v.isMain ? 'main view' : `aug view ${i}`,
            "folder id": fIndex >= 0 ? fIndex + 1 : 'Unknown',
            imageId: fIndex >= 0 ? fIndex + 1 : 'Unknown',
            labelSource: v.labelSource,
            labelSourceIds: labelId ? [labelId] : [],
            editLabelSourceId: labelId,
            bands: v.bands,
            renderMode: v.bands.length === 3 ? 'rgb' : (v.colormap || 'gray'),
            isMain: v.isMain,
            transform: {
              scaleX,
              scaleY: transform.scaleY ?? scaleX,
              offsetX: transform.offsetX ?? 0,
              offsetY: transform.offsetY ?? 0
            },
            crop: v.crop ?? legacyCrop ?? defaultCrop,
            settings: v.settings
          };
        })
  };
}

