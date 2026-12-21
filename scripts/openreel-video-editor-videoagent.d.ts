import type { EditSchema } from "@openreel/core/editing/safe-json";

export interface VideoAgentSource {
  blob: Blob;
  type: string;
  fileHandle?: FileSystemFileHandle | null;
  sourceRange?: { start: number; end: number };
}

interface VideoAgentToolHost {
  signal?: AbortSignal;
  getMediaBlob(id: string): Promise<VideoAgentSource | undefined>;
}

interface VideoAgentToolData {
  dataUrl?: string;
  frames?: { time: number; dataUrl: string }[];
  [key: string]: unknown;
}

export const VIDEOAGENT_TOOL_NAMES: string[];
export const VIDEOAGENT_TOOL_SCHEMAS: Record<string, EditSchema>;
export const VIDEOAGENT_TOOL_DESCRIPTIONS: Record<string, string>;
export const VIDEOAGENT_READ_ONLY_TOOLS: ReadonlySet<string>;
export function executeVideoAgentTool(name: string, args: Record<string, unknown>, host: VideoAgentToolHost): Promise<VideoAgentToolData>;
