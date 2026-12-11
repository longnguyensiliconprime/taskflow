export type Role = 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
export type Priority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type Visibility = 'PRIVATE' | 'WORKSPACE';
export type Locale = 'vi' | 'en';

export interface User {
  id: string;
  email: string;
  name: string;
  locale: Locale;
  createdAt: string;
  emailVerified: boolean;
}
export interface AuthResponse {
  accessToken: string;
  user: User;
}
export interface Ref {
  id: string;
  name: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  role: Role;
  memberCount: number;
  boardCount: number;
  createdAt: string;
}
export interface Workspace {
  id: string;
  name: string;
  role: Role;
  createdAt: string;
}
export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
}
export interface Invite {
  id: string;
  role: Role;
  expiresAt: string;
  maxUses: number | null;
  useCount: number;
  createdAt: string;
  createdBy: Ref;
  status: 'active' | 'expired' | 'revoked' | 'used_up';
}
export interface InvitePreview {
  workspace: Ref;
  role: Role;
  expiresAt: string;
  status: Invite['status'];
  alreadyMember: boolean;
}

export interface BoardPermissions {
  canView: boolean;
  canEdit: boolean;
  canManage: boolean;
  canComment: boolean;
}
export interface BoardSummary {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  visibility: Visibility;
  createdBy: Ref | null;
  cardCount: number;
  createdAt: string;
  permissions: BoardPermissions;
}
export interface CardSummary {
  id: string;
  columnId: string;
  title: string;
  priority: Priority;
  dueDate: string | null;
  position: number;
  assignee: Ref | null;
  createdById: string | null;
  hasDescription: boolean;
  commentCount: number;
  attachmentCount: number;
  version: number;
}
export interface Column {
  id: string;
  name: string;
  position: number;
  cards: CardSummary[];
}
export interface BoardDetail {
  board: { id: string; workspaceId: string; name: string; description: string | null; visibility: Visibility; createdById: string | null };
  myRole: Role;
  permissions: BoardPermissions;
  assignees: Ref[];
  columns: Column[];
}
export interface Comment {
  id: string;
  cardId: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  author: Ref;
}
export interface CardDetail {
  id: string;
  boardId: string;
  columnId: string;
  title: string;
  description: string | null;
  priority: Priority;
  dueDate: string | null;
  archivedAt: string | null;
  assignee: Ref | null;
  createdBy: Ref | null;
  createdAt: string;
  updatedAt: string;
  column: Ref;
  comments: Comment[];
  attachments: Attachment[];
  version: number;
  permissions: BoardPermissions & { canDelete: boolean };
}
export interface ArchivedCard {
  id: string;
  title: string;
  archivedAt: string;
  column: { name: string };
}

export interface AuditItem {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorId: string | null;
  actor: { id: string; name: string; email: string } | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}
export interface AuditPage {
  items: AuditItem[];
  nextCursor: string | null;
}
export interface SessionInfo {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  current: boolean;
}
export interface SecurityEvent {
  id: string;
  action: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface Attachment {
  id: string;
  cardId: string;
  filename: string;
  mimeType: string;
  size: number;
  createdAt: string;
  uploader: Ref | null;
  previewable: boolean;
  canDelete: boolean;
}
export interface Overwrite {
  field: string;
  userId: string;
}
export type TokenScope = 'READ' | 'WRITE';
export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: TokenScope;
  expiresAt: string;
  lastUsedAt: string | null;
  createdAt: string;
}
export type DeliveryStatus = 'PENDING' | 'SUCCESS' | 'FAILED';
export interface Webhook {
  id: string;
  workspaceId: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastDelivery?: { status: DeliveryStatus; createdAt: string; responseStatus: number | null } | null;
}
export interface WebhookDelivery {
  id: string;
  webhookId: string;
  event: string;
  status: DeliveryStatus;
  attempts: number;
  responseStatus: number | null;
  error: string | null;
  durationMs: number | null;
  lastAttemptAt: string | null;
  redeliveryOf: string | null;
  createdAt: string;
  payload: unknown;
}
export interface DeliveryPage {
  items: WebhookDelivery[];
  nextCursor: string | null;
}
