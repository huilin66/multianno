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
        if (!json.views || !json.folders) {
          throw new Error("Invalid project file format. Missing views or folders.");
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

  return {
        schemaVersion: 2,
        projectName: state.projectName || "Untitled Project",
        workspacePath: mainWorkspacePath,
        labelFolders: state.labelFolders,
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
          return {
            id: v.isMain ? 'main view' : `aug view ${i}`, 
            "folder id": fIndex >= 0 ? fIndex + 1 : 'Unknown',
            bands: v.bands,
            labelSource: v.labelSource,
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

