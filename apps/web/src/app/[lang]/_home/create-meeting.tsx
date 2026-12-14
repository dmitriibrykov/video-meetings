'use client';

import {
  Alert,
  Button,
  Description,
  FieldError,
  Form,
  Input,
  Label,
  Modal,
  Spinner,
  TextArea,
  TextField,
  useOverlayState,
} from '@heroui/react';
import { CalendarPlus, Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import {
  startTransition,
  useActionState,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { createMeeting } from './actions';
import {
  createMeetingSchema,
  PARTICIPANTS_MAX,
  TITLE_MAX_LENGTH,
  type CreateMeetingErrorCode,
  type CreateMeetingField,
  type CreateMeetingState,
} from './schema';

/** The "New meeting" button and its modal form. */
export function CreateMeeting() {
  const t = useTranslations('home.createMeeting');
  const state = useOverlayState();

  return (
    <Modal state={state}>
      <Button>
        <Plus aria-hidden className="size-4" />
        {t('open')}
      </Button>
      <Modal.Backdrop>
        <Modal.Container placement="auto">
          <Modal.Dialog className="sm:max-w-md">
            <Modal.CloseTrigger aria-label={t('close')} />
            <Modal.Header>
              <Modal.Icon className="bg-accent-soft text-accent-soft-foreground">
                <CalendarPlus aria-hidden className="size-5" />
              </Modal.Icon>
              <Modal.Heading>{t('title')}</Modal.Heading>
              <p className="mt-1.5 text-sm leading-5 text-muted">{t('description')}</p>
            </Modal.Header>
            {/* Mounted only while the modal is open, so every opening starts with a clean form. */}
            <CreateMeetingForm onCreated={state.close} />
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

const initialState: CreateMeetingState = {};

function CreateMeetingForm({ onCreated }: { onCreated: () => void }) {
  const locale = useLocale();
  const t = useTranslations('home.createMeeting');
  const tErrors = useTranslations('home.createMeeting.errors');
  const [state, formAction, isPending] = useActionState(
    createMeeting.bind(null, locale),
    initialState,
  );
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  // Computed once per opening; the form is client-only, so there is no hydration mismatch.
  const [defaultDate] = useState(nextFullHour);

  const translateError = (code: CreateMeetingErrorCode) =>
    tErrors(code, { max: code === 'titleTooLong' ? TITLE_MAX_LENGTH : PARTICIPANTS_MAX });

  const validateField = (field: CreateMeetingField) => (value: string) => {
    // The date field holds a local `datetime-local` value; only its presence is checked here,
    // the server validates the ISO instant derived from it.
    const result =
      field === 'date'
        ? createMeetingSchema.shape.date.in.safeParse(value)
        : createMeetingSchema.shape[field].safeParse(value);
    return result.success
      ? null
      : translateError(result.error.issues[0].message as CreateMeetingErrorCode);
  };

  useEffect(() => {
    if (state.createdId) {
      onCreated();
    } else if (state.error) {
      alertRef.current?.focus();
    } else if (state.fieldErrors) {
      formRef.current
        ?.querySelector<HTMLElement>('input[aria-invalid="true"], textarea[aria-invalid="true"]')
        ?.focus();
    }
  }, [state, onCreated]);

  // Memoized so React Aria sees a new object only when the server returns new errors.
  const validationErrors = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(state.fieldErrors ?? {}).map(([field, codes]) => [
          field,
          codes.map(translateError),
        ]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `translateError` changes only with the locale
    [state.fieldErrors],
  );

  // Dispatch from onSubmit instead of `<form action>` so a server error keeps the user's input.
  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    // `datetime-local` has no time zone; the browser knows the user's, so convert here.
    const localDate = new Date(String(formData.get('date')));
    if (!Number.isNaN(localDate.getTime())) {
      formData.set('date', localDate.toISOString());
    }
    startTransition(() => formAction(formData));
  };

  return (
    <>
      <Modal.Body className="p-6">
        <Form
          ref={formRef}
          className="flex flex-col gap-4"
          id={formId}
          validationErrors={validationErrors}
          onSubmit={handleSubmit}
        >
          {state.error ? (
            <Alert
              ref={alertRef}
              className="outline-none"
              role="alert"
              status="danger"
              tabIndex={-1}
            >
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Title>{t('errorTitle')}</Alert.Title>
                <Alert.Description>{translateError(state.error)}</Alert.Description>
              </Alert.Content>
            </Alert>
          ) : null}

          <TextField
            autoFocus
            isRequired
            className="w-full"
            maxLength={TITLE_MAX_LENGTH}
            name="title"
            validate={validateField('title')}
          >
            <Label>{t('titleLabel')}</Label>
            <Input placeholder={t('titlePlaceholder')} />
            <FieldError />
          </TextField>

          <TextField
            isRequired
            className="w-full"
            defaultValue={defaultDate}
            name="date"
            type="datetime-local"
            validate={validateField('date')}
          >
            <Label>{t('dateLabel')}</Label>
            <Input />
            <FieldError />
          </TextField>

          <TextField
            className="w-full"
            name="participants"
            validate={validateField('participants')}
          >
            <Label>{t('participantsLabel')}</Label>
            <TextArea placeholder={t('participantsPlaceholder')} rows={3} />
            <Description>{t('participantsHint')}</Description>
            <FieldError />
          </TextField>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button slot="close" variant="secondary">
          {t('cancel')}
        </Button>
        <Button form={formId} isPending={isPending} type="submit">
          {({ isPending: pending }) => (
            <>
              {pending ? <Spinner color="current" size="sm" /> : null}
              {pending ? t('submitting') : t('submit')}
            </>
          )}
        </Button>
      </Modal.Footer>
    </>
  );
}

/** The next full hour as a `datetime-local` value (`YYYY-MM-DDTHH:mm`) in the local time zone. */
function nextFullHour(): string {
  const date = new Date();
  date.setHours(date.getHours() + 1, 0, 0, 0);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:00`;
}
