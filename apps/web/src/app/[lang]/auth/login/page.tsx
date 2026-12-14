import { linkVariants } from '@heroui/styles';
import type { Metadata } from 'next';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth-shell';
import { Link } from '@/i18n/navigation';
import { LoginForm } from './login-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('login.metadata');
  return { title: t('title') };
}

export default function LoginPage() {
  const t = useTranslations('login');

  return (
    <AuthShell
      footer={
        <p className="text-center text-sm text-muted">
          {t.rich('noAccount', {
            link: (chunks) => (
              <Link
                className={linkVariants().base({
                  className: 'font-medium underline underline-offset-4',
                })}
                href="/auth/register"
              >
                {chunks}
              </Link>
            ),
          })}
        </p>
      }
      subtitle={t('subtitle')}
      title={t('title')}
    >
      <LoginForm />
    </AuthShell>
  );
}
