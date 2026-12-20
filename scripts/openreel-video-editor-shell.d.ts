import type { ToolResult } from "@openreel/agent";

type ShellServer = (path: string, init: RequestInit) => Promise<Response>;

export function runShell(args: Record<string, unknown>, options?: { signal?: AbortSignal; server?: ShellServer }): Promise<ToolResult>;
export function writeShellFile(args: Record<string, unknown>, options?: { signal?: AbortSignal; server?: ShellServer }): Promise<ToolResult>;
export function copyIntoShell(blob: Blob, path: string, options?: { server?: ShellServer }): Promise<{ path: string; bytes: number; sandbox: "server" | "browser" }>;
export function readShellFile(path: string, name?: string, options?: { server?: ShellServer }): Promise<File>;
export function safeFileName(name: string): string;
