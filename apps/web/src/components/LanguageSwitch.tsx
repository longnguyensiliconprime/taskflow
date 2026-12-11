import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { setLanguage } from '../i18n';
import { http } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Locale, User } from '../lib/types';

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  const { user, updateUser } = useAuth();
  const change = (lng: Locale) => {
    setLanguage(lng);
    if (user) void http.patch<User>('/me', { locale: lng }).then(updateUser).catch(() => undefined);
  };
  return (
    <label className="inline-flex items-center gap-1 text-sm text-slate-600">
      <Languages size={16} aria-hidden />
      <span className="sr-only">{t('nav.language')}</span>
      <select
        aria-label={t('nav.language')}
        value={i18n.language}
        onChange={(e) => change(e.target.value as Locale)}
        className="rounded-md border-0 bg-transparent py-1 pr-1 text-sm focus:ring-2 focus:ring-indigo-500/30"
      >
        <option value="vi">Tiếng Việt</option>
        <option value="en">English</option>
      </select>
    </label>
  );
}
