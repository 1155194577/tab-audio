import type { ReactElement } from "react";

export function WorkspaceControl(): ReactElement;
export function openWorkspacesDialog(): void;
export function getActiveWorkspaceLabel(): string;
export function subscribeWorkspaceLabel(listener: () => void): () => void;
export function applyActiveWorkspacePrompt(body: unknown): unknown;
