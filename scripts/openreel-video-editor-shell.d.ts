import type { ToolResult } from "@openreel/agent";

export function runShell(args: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<ToolResult>;
export function copyIntoShell(blob: Blob, path: string): Promise<{ path: string; bytes: number }>;
export function readShellFile(path: string, name?: string): Promise<File>;
export function safeFileName(name: string): string;
