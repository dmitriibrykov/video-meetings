'use client';

import { Button, Spinner } from '@heroui/react';
import { LogOut } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useFormStatus } from 'react-dom';
import { logout } from './logout-action';

export function LogoutButton() {
  const locale = useLocale();

  return (
    // A plain form action is fine here: the form has no fields to lose on reset.
    <form action={logout.bind(null, locale)}>
      <SubmitButton />
    </form>
  );
}

function SubmitButton() {
  const t = useTranslations('header');
  const { pending } = useFormStatus();

  return (
    <Button isPending={pending} type="submit" variant="tertiary">
      {pending ? <Spinner color="current" size="sm" /> : <LogOut aria-hidden className="size-4" />}
      {t('logout')}
    </Button>
  );
}
