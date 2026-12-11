import type { MailMessage } from './mail.module';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(title: string, paragraphs: string[], action?: { label: string; url: string }) {
  const btn = action
    ? `<p><a href="${esc(action.url)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(action.label)}</a></p><p style="color:#667;font-size:13px">${esc(action.url)}</p>`
    : '';
  const html = `<div style="font-family:system-ui,sans-serif;max-width:520px;margin:auto;color:#1d2433"><h2>${esc(title)}</h2>${paragraphs
    .map((p) => `<p>${esc(p)}</p>`)
    .join('')}${btn}<p style="color:#667;font-size:13px">TaskFlow</p></div>`;
  const text = [title, '', ...paragraphs, ...(action ? ['', `${action.label}: ${action.url}`] : [])].join('\n');
  return { html, text };
}

type Locale = 'vi' | 'en';
const loc = (l: string): Locale => (l === 'en' ? 'en' : 'vi');

// No display name here: the address is unproven, so the sender could use the name to put arbitrary text in our email.
export function verifyEmailMail(to: string, locale: string, url: string): MailMessage {
  const t = {
    vi: { s: 'Xác thực email TaskFlow', p: ['Chào bạn,', 'Bấm nút bên dưới để xác thực email. Link có hiệu lực trong 24 giờ.'], a: 'Xác thực email' },
    en: { s: 'Verify your TaskFlow email', p: ['Hi,', 'Click the button below to verify your email. The link expires in 24 hours.'], a: 'Verify email' },
  }[loc(locale)];
  return { to, subject: t.s, ...layout(t.s, t.p, { label: t.a, url }) };
}

export function resetPasswordMail(to: string, name: string, locale: string, url: string): MailMessage {
  const t = {
    vi: {
      s: 'Đặt lại mật khẩu TaskFlow',
      p: [`Chào ${name},`, 'Có yêu cầu đặt lại mật khẩu cho tài khoản của bạn. Link dùng được một lần và hết hạn sau 1 giờ.', 'Nếu không phải bạn, hãy bỏ qua email này.'],
      a: 'Đặt lại mật khẩu',
    },
    en: {
      s: 'Reset your TaskFlow password',
      p: [`Hi ${name},`, 'Someone asked to reset your password. The link works once and expires in 1 hour.', 'If this was not you, ignore this email.'],
      a: 'Reset password',
    },
  }[loc(locale)];
  return { to, subject: t.s, ...layout(t.s, t.p, { label: t.a, url }) };
}

export function accountLockedMail(to: string, name: string, locale: string, minutes: number, resetUrl: string): MailMessage {
  const t = {
    vi: {
      s: 'Tài khoản TaskFlow tạm bị khóa',
      p: [`Chào ${name},`, `Tài khoản của bạn bị khóa đăng nhập ${minutes} phút do nhập sai mật khẩu nhiều lần.`, 'Nếu không phải bạn, hãy đặt lại mật khẩu.'],
      a: 'Đặt lại mật khẩu',
    },
    en: {
      s: 'Your TaskFlow account is temporarily locked',
      p: [`Hi ${name},`, `Sign-in is locked for ${minutes} minutes after too many wrong passwords.`, 'If this was not you, reset your password.'],
      a: 'Reset password',
    },
  }[loc(locale)];
  return { to, subject: t.s, ...layout(t.s, t.p, { label: t.a, url: resetUrl }) };
}
