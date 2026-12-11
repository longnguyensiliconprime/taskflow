import { ChevronLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useOutletContext, useParams } from 'react-router-dom';
import { RoleBadge, Spinner } from '../components/ui';
import { useWorkspace } from '../lib/queries';
import { atLeast } from '../lib/roles';
import type { Workspace } from '../lib/types';
import { NotFound } from './NotFound';

export const useWorkspaceCtx = () => useOutletContext<{ workspace: Workspace }>();

export function WorkspaceLayout() {
  const { t } = useTranslation();
  const { wsId = '' } = useParams();
  const { data: workspace, isLoading, isError } = useWorkspace(wsId);
  if (isLoading) return <Spinner />;
  if (isError || !workspace) return <NotFound />;
  const tabs = [
    { to: '', label: t('nav.boards'), end: true },
    { to: 'members', label: t('nav.members') },
    ...(atLeast(workspace.role, 'ADMIN')
      ? [
          { to: 'audit', label: t('nav.audit') },
          { to: 'webhooks', label: t('nav.webhooks') },
        ]
      : []),
    { to: 'settings', label: t('nav.settings') },
  ];
  return (
    <div className="mx-auto max-w-6xl px-3 py-5 sm:px-6 sm:py-8">
      <Link to="/" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
        <ChevronLeft size={16} /> {t('nav.workspaces')}
      </Link>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold break-words">{workspace.name}</h1>
        <RoleBadge role={workspace.role} />
      </div>
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-slate-200" aria-label="workspace">
        {tabs.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              `-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap ${isActive ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet context={{ workspace }} />
    </div>
  );
}
