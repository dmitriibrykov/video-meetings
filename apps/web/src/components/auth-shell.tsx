import { Card } from '@heroui/react';
import { Video } from 'lucide-react';
import type { ReactNode } from 'react';

interface AuthShellProps {
  title: string;
  subtitle: string;
  /** The form, rendered inside the card. */
  children: ReactNode;
  /** Shown under the card, e.g. a link to the other auth page. */
  footer?: ReactNode;
}

/** Centered card layout shared by the sign-in and sign-up pages. */
export function AuthShell({ title, subtitle, children, footer }: AuthShellProps) {
  return (
    <main className="relative flex flex-1 items-center justify-center overflow-hidden px-4 py-16">
      {/* Decorative background glow */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute -top-40 left-1/2 size-[36rem] -translate-x-1/2 rounded-full bg-accent/20 blur-3xl" />
        <div className="absolute -bottom-48 -right-24 size-[28rem] rounded-full bg-accent/10 blur-3xl" />
      </div>

      <div className="flex w-full max-w-md flex-col items-center gap-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-accent text-accent-foreground shadow-lg shadow-accent/30">
            <Video aria-hidden className="size-6" />
          </div>
          <div className="flex flex-col gap-1">
            <h1 className="text-3xl font-semibold tracking-tight text-balance">{title}</h1>
            <p className="text-balance text-muted">{subtitle}</p>
          </div>
        </div>

        <Card className="w-full p-6 shadow-xl sm:p-8">
          <Card.Content>{children}</Card.Content>
        </Card>

        {footer}
      </div>
    </main>
  );
}
