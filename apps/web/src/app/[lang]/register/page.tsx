import { linkVariants } from '@heroui/styles';
import type { Metadata } from 'next';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth-shell';
import { Link } from '@/i18n/navigation';
import { RegisterForm } from './register-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('register.metadata');
  return { title: t('title') };
}

export default function RegisterPage() {
  const t = useTranslations('register');

  return (
    <AuthShell
      footer={
        <div className="flex flex-col items-center gap-3 text-center text-sm">
          <p className="text-muted">
            {t.rich('haveAccount', {
              link: (chunks) => (
                <Link
                  className={linkVariants().base({
                    className: 'font-medium underline underline-offset-4',
                  })}
                  href="/auth/login"
                >
                  {chunks}
                </Link>
              ),
            })}
          </p>
          <p className="text-xs text-muted">{t('terms')}</p>
        </div>
      }
      subtitle={t('subtitle')}
      title={t('title')}
    >
      <RegisterForm />
    </AuthShell>
  );
}
