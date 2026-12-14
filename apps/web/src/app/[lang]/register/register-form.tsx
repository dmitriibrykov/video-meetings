'use client';

import {
  Alert,
  Button,
  Description,
  FieldError,
  Form,
  InputGroup,
  Label,
  Spinner,
  TextField,
} from '@heroui/react';
import {
  startTransition,
  useActionState,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { register } from './actions';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  registerSchema,
  type RegisterErrorCode,
  type RegisterState,
} from './schema';
import { Eye, EyeOff, Lock, Mail } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

const initialState: RegisterState = {};

export function RegisterForm() {
  const locale = useLocale();
  const t = useTranslations('register.form');
  const tErrors = useTranslations('register.errors');
  const [state, formAction, isPending] = useActionState(register.bind(null, locale), initialState);
  const [isPasswordVisible, setIsPasswordVisible] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  const translateError = (code: RegisterErrorCode) =>
    tErrors(code, { min: PASSWORD_MIN_LENGTH, max: PASSWORD_MAX_LENGTH });

  // Client-side validation with the same schema and messages as the server. A `validate`
  // result takes precedence over the browser's own messages for `required`, `type="email"`
  // and `minLength`, which would otherwise be in the browser's language, not the page's.
  const validateField = (field: keyof typeof registerSchema.shape) => (value: string) => {
    const result = registerSchema.shape[field].safeParse(value);
    return result.success
      ? null
      : translateError(result.error.issues[0].message as RegisterErrorCode);
  };

  // React Aria focuses the first invalid field only for client-side errors. After the server
  // answers with an error, move focus to it so keyboard and screen reader users notice it.
  useEffect(() => {
    if (state.error) {
      alertRef.current?.focus();
    } else if (state.fieldErrors) {
      formRef.current?.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
    }
  }, [state]);

  // Memoized so React Aria sees a new object only when the server returns new errors.
  const validationErrors = useMemo(() => {
    const { email, password } = state.fieldErrors ?? {};
    return {
      ...(email && { email: email.map(translateError) }),
      ...(password && { password: password.map(translateError) }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `translateError` changes only with the locale
  }, [state.fieldErrors]);

  // Dispatch from onSubmit instead of `<form action>`: React resets the form after a form
  // action, which would wipe what the user typed when the server returns an error.
  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(() => formAction(formData));
  };

  return (
    <Form
      ref={formRef}
      className="flex flex-col gap-5"
      validationErrors={validationErrors}
      onSubmit={handleSubmit}
    >
      {state.error ? (
        // HeroUI's Alert has no live-region role of its own.
        <Alert ref={alertRef} className="outline-none" role="alert" status="danger" tabIndex={-1}>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{t('errorTitle')}</Alert.Title>
            <Alert.Description>{translateError(state.error)}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}

      <TextField
        isRequired
        autoComplete="email"
        maxLength={254}
        name="email"
        type="email"
        validate={validateField('email')}
      >
        <Label>{t('emailLabel')}</Label>
        <InputGroup fullWidth>
          <InputGroup.Prefix>
            <Mail aria-hidden className="size-4 text-muted" />
          </InputGroup.Prefix>
          <InputGroup.Input placeholder={t('emailPlaceholder')} />
        </InputGroup>
        <FieldError />
      </TextField>

      <TextField
        isRequired
        autoComplete="new-password"
        maxLength={PASSWORD_MAX_LENGTH}
        minLength={PASSWORD_MIN_LENGTH}
        name="password"
        type={isPasswordVisible ? 'text' : 'password'}
        validate={validateField('password')}
      >
        <Label>{t('passwordLabel')}</Label>
        <InputGroup fullWidth>
          <InputGroup.Prefix>
            <Lock aria-hidden className="size-4 text-muted" />
          </InputGroup.Prefix>
          <InputGroup.Input placeholder={t('passwordPlaceholder')} />
          <InputGroup.Suffix>
            <Button
              isIconOnly
              aria-label={isPasswordVisible ? t('hidePassword') : t('showPassword')}
              variant="ghost"
              onPress={() => setIsPasswordVisible((visible) => !visible)}
            >
              {isPasswordVisible ? (
                <EyeOff aria-hidden className="size-4 text-muted" />
              ) : (
                <Eye aria-hidden className="size-4 text-muted" />
              )}
            </Button>
          </InputGroup.Suffix>
        </InputGroup>
        <Description>{t('passwordHint', { min: PASSWORD_MIN_LENGTH })}</Description>
        <FieldError />
      </TextField>

      <Button fullWidth className="mt-1" isPending={isPending} size="lg" type="submit">
        {({ isPending: pending }) => (
          <>
            {pending ? <Spinner color="current" size="sm" /> : null}
            {pending ? t('submitting') : t('submit')}
          </>
        )}
      </Button>
    </Form>
  );
}
