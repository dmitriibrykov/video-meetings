import type { Metadata } from 'next';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { AuthShell } from '@/components/auth-shell';
import { RegisterForm } from './register-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('register.metadata');
  return { title: t('title') };
}

export default function RegisterPage() {
  const t = useTranslations('register');

  return (
    <AuthShell
      footer={<p className="text-center text-xs text-muted">{t('terms')}</p>}
      subtitle={t('subtitle')}
      title={t('title')}
    >
      <RegisterForm />
    </AuthShell>
  );
}
