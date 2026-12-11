import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-md py-20 text-center">
      <p className="mb-4 text-slate-600">{t('common.notFound')}</p>
      <Link to="/" className="font-medium text-indigo-600 hover:underline">
        {t('common.goHome')}
      </Link>
    </div>
  );
}
