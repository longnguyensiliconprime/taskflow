import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Spinner } from '../components/ui';
import { http } from '../lib/api';
import { errorMessage } from '../lib/format';
import { qk } from '../lib/queries';
import type { InvitePreview, Role } from '../lib/types';

export function InvitePage() {
  const { t } = useTranslation();
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const preview = useQuery({ queryKey: ['invite', token], queryFn: () => http.get<InvitePreview>(`/invites/${encodeURIComponent(token)}`) });
  const accept = useMutation({
    mutationFn: () => http.post<{ workspaceId: string; role: Role }>(`/invites/${encodeURIComponent(token)}/accept`),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: qk.workspaces });
      navigate(`/w/${r.workspaceId}`);
    },
  });

  return (
    <div className="mx-auto max-w-md px-3 py-12">
      <div className="card-surface p-6 text-center">
        <h1 className="mb-4 text-xl font-semibold">{t('invite.title')}</h1>
        {preview.isLoading ? (
          <Spinner />
        ) : preview.isError ? (
          <p className="text-rose-700">{errorMessage(preview.error)}</p>
        ) : preview.data ? (
          <>
            <p className="mb-6 text-slate-700">
              <Trans
                i18nKey="invite.joinAs"
                values={{ workspace: preview.data.workspace.name, role: t(`roles.${preview.data.role}`) }}
                components={{ b: <strong /> }}
              />
            </p>
            {preview.data.alreadyMember ? (
              <>
                <p className="mb-4 text-sm text-slate-600">{t('invite.alreadyMember')}</p>
                <Link to={`/w/${preview.data.workspace.id}`} className="font-medium text-indigo-600 hover:underline">
                  {t('invite.open')}
                </Link>
              </>
            ) : preview.data.status !== 'active' ? (
              <p className="text-rose-700">{t(`invite.status.${preview.data.status}`)}</p>
            ) : (
              <Button className="w-full" loading={accept.isPending} onClick={() => accept.mutate()}>
                {t('invite.accept')}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
