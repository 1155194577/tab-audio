import type { EditSchema } from "@openreel/core/editing/safe-json";

interface CreativeModelSource {
  name: string;
  blob: Blob;
}

interface CreativeToolHost {
  signal?: AbortSignal;
  getMediaBlob?(id: string): Promise<CreativeModelSource | undefined>;
  importMediaFile?(file: File): Promise<{ id: string; name: string; metadata?: { duration?: number } }>;
}

export const CREATIVE_TOOL_NAMES: string[];
export const CREATIVE_TOOL_SCHEMAS: Record<string, EditSchema>;
export const CREATIVE_TOOL_DESCRIPTIONS: Record<string, string>;
export function executeCreativeTool(name: string, args: Record<string, unknown>, host?: CreativeToolHost): Promise<unknown>;
export function rememberCreativeModel(projectId: string, file: File): string;
export function listCreativeModels(projectId: string): { id: string; name: string; type: "model" }[];
export function getCreativeModel(projectId: string, id: string): CreativeModelSource | undefined;
