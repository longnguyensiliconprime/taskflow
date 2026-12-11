import { useQuery } from '@tanstack/react-query';
import { http } from './api';
import type { BoardDetail, BoardSummary, Member, Workspace, WorkspaceSummary } from './types';

export const qk = {
  workspaces: ['workspaces'] as const,
  workspace: (id: string) => ['workspace', id] as const,
  members: (id: string) => ['members', id] as const,
  invites: (id: string) => ['invites', id] as const,
  boards: (id: string) => ['boards', id] as const,
  board: (id: string) => ['board', id] as const,
  card: (id: string) => ['card', id] as const,
  archived: (id: string) => ['archived', id] as const,
  audit: (id: string) => ['audit', id] as const,
  attachments: (cardId: string) => ['attachments', cardId] as const,
  tokens: ['tokens'] as const,
  webhooks: (wsId: string) => ['webhooks', wsId] as const,
  deliveries: (webhookId: string) => ['deliveries', webhookId] as const,
  sessions: ['sessions'] as const,
  security: ['security-events'] as const,
};

export const useWorkspaces = () => useQuery({ queryKey: qk.workspaces, queryFn: () => http.get<WorkspaceSummary[]>('/workspaces') });
export const useWorkspace = (id: string) => useQuery({ queryKey: qk.workspace(id), queryFn: () => http.get<Workspace>(`/workspaces/${id}`) });
export const useMembers = (id: string, opts: { alwaysRefetch?: boolean } = {}) =>
  useQuery({
    queryKey: qk.members(id),
    queryFn: () => http.get<Member[]>(`/workspaces/${id}/members`),
    ...(opts.alwaysRefetch ? { refetchOnMount: 'always' as const } : {}),
  });
export const useBoards = (wsId: string) => useQuery({ queryKey: qk.boards(wsId), queryFn: () => http.get<BoardSummary[]>(`/workspaces/${wsId}/boards`) });
export const useBoard = (id: string, opts: { poll?: boolean } = {}) =>
  useQuery({
    queryKey: qk.board(id),
    queryFn: () => http.get<BoardDetail>(`/boards/${id}`),
    // Real-time events keep the board fresh; poll only while the socket is down.
    refetchInterval: opts.poll ? 20_000 : false,
  });
